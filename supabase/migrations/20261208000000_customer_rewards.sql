-- Poshakh Stars: customer app member rewards. Service-role only; the customer app calls these functions server-side.
begin;
set local lock_timeout = '5s';

create table public.customer_rewards (
  phone text primary key check (phone ~ '^\+91[6-9][0-9]{9}$'),
  referral_code text not null unique check (referral_code ~ '^PSK[A-Z0-9]{6}$'),
  referred_by text references public.customer_rewards(referral_code),
  birthday date,
  created_at timestamptz not null default now()
);

create table public.customer_reward_ledger (
  id bigint generated always as identity primary key,
  phone text not null references public.customer_rewards(phone),
  ref text not null,
  kind text not null check (kind in ('earn','referral_bonus','stars','welcome','referral','birthday')),
  stars integer not null default 0,
  amount numeric not null default 0 check (amount >= 0),
  status text not null check (status in ('pending','confirmed')),
  created_at timestamptz not null default now(),
  confirmed_at timestamptz,
  unique (ref, kind)
);
create index customer_reward_ledger_phone_idx on public.customer_reward_ledger (phone, created_at desc);

alter table public.customer_rewards enable row level security;
alter table public.customer_reward_ledger enable row level security;
revoke all on public.customer_rewards, public.customer_reward_ledger from public, anon, authenticated;
grant select, insert, update, delete on public.customer_rewards, public.customer_reward_ledger to service_role;

-- Pending redemptions hold a reward for two hours while the customer pays; after that they no longer count.
create function public.customer_reward_live(p_status text, p_created timestamptz)
returns boolean language sql stable as $$ select p_status = 'confirmed' or p_created > now() - interval '2 hours' $$;

create function public.ensure_customer_rewards(p_phone text)
returns public.customer_rewards language plpgsql security definer set search_path = public as $$
declare
  rec public.customer_rewards%rowtype;
  code text;
begin
  select * into rec from public.customer_rewards where phone = p_phone for update;
  if found then return rec; end if;
  loop
    code := 'PSK' || upper(substr(md5(random()::text || clock_timestamp()::text || p_phone), 1, 6));
    exit when not exists (select 1 from public.customer_rewards where referral_code = code);
  end loop;
  insert into public.customer_rewards (phone, referral_code) values (p_phone, code) on conflict (phone) do nothing;
  select * into rec from public.customer_rewards where phone = p_phone for update;
  return rec;
end $$;

create function public.customer_reward_status(p_phone text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  member public.customer_rewards%rowtype;
  result jsonb;
begin
  member := public.ensure_customer_rewards(p_phone);
  select jsonb_build_object(
    'stars', coalesce(sum(l.stars) filter (where public.customer_reward_live(l.status, l.created_at)), 0),
    'yearStars', coalesce(sum(l.stars) filter (where l.kind in ('earn','referral_bonus') and l.status = 'confirmed' and l.created_at > now() - interval '365 days'), 0),
    'paidOrders', count(*) filter (where l.kind = 'earn' and l.status = 'confirmed'),
    'firstOrderRewardUsed', coalesce(bool_or(l.kind in ('welcome','referral') and public.customer_reward_live(l.status, l.created_at)), false),
    'birthdayUsed', coalesce(bool_or(l.kind = 'birthday' and public.customer_reward_live(l.status, l.created_at)
      and date_part('year', l.created_at at time zone 'Asia/Kolkata') = date_part('year', now() at time zone 'Asia/Kolkata')), false))
  into result from public.customer_reward_ledger l where l.phone = p_phone;
  return result || jsonb_build_object('referralCode', member.referral_code, 'referred', member.referred_by is not null,
    'birthday', to_char(member.birthday, 'YYYY-MM-DD'));
end $$;

create function public.reserve_customer_reward(p_phone text, p_ref text, p_kind text, p_stars integer, p_amount numeric)
returns void language plpgsql security definer set search_path = public as $$
declare
  member public.customer_rewards%rowtype;
  st jsonb;
begin
  if p_kind not in ('stars','welcome','referral','birthday') or p_amount is null or p_amount <= 0 then raise exception 'reward_unavailable'; end if;
  member := public.ensure_customer_rewards(p_phone);
  st := public.customer_reward_status(p_phone);
  if p_kind = 'stars' and (p_stars is null or p_stars <= 0 or (st->>'stars')::int < p_stars) then raise exception 'reward_unavailable'; end if;
  if p_kind in ('welcome','referral') and ((st->>'paidOrders')::int > 0 or (st->>'firstOrderRewardUsed')::boolean) then raise exception 'reward_unavailable'; end if;
  if p_kind = 'referral' and member.referred_by is null then raise exception 'reward_unavailable'; end if;
  if p_kind = 'birthday' and (member.birthday is null or (st->>'birthdayUsed')::boolean
    or date_part('month', member.birthday) <> date_part('month', now() at time zone 'Asia/Kolkata')) then raise exception 'reward_unavailable'; end if;
  insert into public.customer_reward_ledger (phone, ref, kind, stars, amount, status)
  values (p_phone, p_ref, p_kind, case when p_kind = 'stars' then -p_stars else 0 end, p_amount, 'pending');
end $$;

create function public.release_customer_reward(p_ref text)
returns void language sql security definer set search_path = public as $$
  delete from public.customer_reward_ledger where ref = p_ref and status = 'pending';
$$;

-- Called after a verified payment. Idempotent: confirms the order's redemption, adds earned stars and the referrer's bonus once.
create function public.settle_customer_reward(p_ref text, p_phone text, p_paid numeric, p_rate integer, p_gold_rate integer, p_gold_threshold integer, p_referral_bonus integer)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  member public.customer_rewards%rowtype;
  year_stars integer;
  earned integer;
  first_order boolean;
  referrer text;
begin
  member := public.ensure_customer_rewards(p_phone);
  update public.customer_reward_ledger set status = 'confirmed', confirmed_at = now() where ref = p_ref and phone = p_phone and status = 'pending';
  if exists (select 1 from public.customer_reward_ledger where ref = p_ref and kind = 'earn') then
    return jsonb_build_object('earned', 0);
  end if;
  first_order := not exists (select 1 from public.customer_reward_ledger where phone = p_phone and kind = 'earn' and status = 'confirmed');
  select coalesce(sum(stars), 0) into year_stars from public.customer_reward_ledger
    where phone = p_phone and status = 'confirmed' and kind in ('earn','referral_bonus') and created_at > now() - interval '365 days';
  earned := greatest(0, floor(coalesce(p_paid, 0) / 100))::int * case when year_stars >= p_gold_threshold then p_gold_rate else p_rate end;
  insert into public.customer_reward_ledger (phone, ref, kind, stars, status, confirmed_at) values (p_phone, p_ref, 'earn', earned, 'confirmed', now());
  if first_order and member.referred_by is not null then
    select phone into referrer from public.customer_rewards where referral_code = member.referred_by;
    if referrer is not null and referrer <> p_phone then
      insert into public.customer_reward_ledger (phone, ref, kind, stars, status, confirmed_at)
      values (referrer, p_ref, 'referral_bonus', p_referral_bonus, 'confirmed', now()) on conflict (ref, kind) do nothing;
    end if;
  end if;
  return jsonb_build_object('earned', earned);
end $$;

create function public.set_customer_reward_profile(p_phone text, p_referral_code text, p_birthday date)
returns void language plpgsql security definer set search_path = public as $$
declare
  member public.customer_rewards%rowtype;
begin
  member := public.ensure_customer_rewards(p_phone);
  if p_referral_code is not null then
    if member.referred_by is not null then raise exception 'referral_already_set'; end if;
    if p_referral_code = member.referral_code or not exists (select 1 from public.customer_rewards where referral_code = p_referral_code) then raise exception 'referral_invalid'; end if;
    if exists (select 1 from public.customer_reward_ledger where phone = p_phone and kind = 'earn' and status = 'confirmed') then raise exception 'referral_too_late'; end if;
    update public.customer_rewards set referred_by = p_referral_code where phone = p_phone;
  end if;
  if p_birthday is not null then
    if member.birthday is not null then raise exception 'birthday_already_set'; end if;
    update public.customer_rewards set birthday = p_birthday where phone = p_phone;
  end if;
end $$;

revoke all on function public.customer_reward_live(text, timestamptz), public.ensure_customer_rewards(text), public.customer_reward_status(text),
  public.reserve_customer_reward(text, text, text, integer, numeric), public.release_customer_reward(text),
  public.settle_customer_reward(text, text, numeric, integer, integer, integer, integer), public.set_customer_reward_profile(text, text, date)
  from public, anon, authenticated;
grant execute on function public.customer_reward_live(text, timestamptz), public.ensure_customer_rewards(text), public.customer_reward_status(text),
  public.reserve_customer_reward(text, text, text, integer, numeric), public.release_customer_reward(text),
  public.settle_customer_reward(text, text, numeric, integer, integer, integer, integer), public.set_customer_reward_profile(text, text, date)
  to service_role;

commit;
