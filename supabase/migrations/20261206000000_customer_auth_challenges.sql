-- Short-lived login challenges for the customer app (poshakh-store).
-- Service-role only: customers never read this table directly.
create table if not exists public.customer_auth_challenges (
  id uuid primary key,
  channel text not null check (channel in ('sms', 'whatsapp', 'truecaller')),
  phone text check (phone is null or phone ~ '^\+91[6-9][0-9]{9}$'),
  ip_hash text not null,
  code_hash text,
  provider_ref text,
  status text not null default 'pending' check (status in ('pending', 'verified', 'rejected', 'failed', 'consumed')),
  attempts integer not null default 0,
  verified_phone text check (verified_phone is null or verified_phone ~ '^\+91[6-9][0-9]{9}$'),
  verified_name text check (verified_name is null or length(verified_name) <= 80),
  expires_at timestamptz not null,
  created_at timestamptz not null default now()
);

create index if not exists customer_auth_challenges_phone_idx on public.customer_auth_challenges (phone, created_at desc);
create index if not exists customer_auth_challenges_ip_idx on public.customer_auth_challenges (ip_hash, created_at desc);

alter table public.customer_auth_challenges enable row level security;
revoke all on public.customer_auth_challenges from anon, authenticated;

-- Creates a challenge after enforcing per-phone and per-IP send limits.
create or replace function public.customer_auth_create_challenge(
  p_id uuid,
  p_channel text,
  p_phone text,
  p_ip_hash text,
  p_code_hash text,
  p_ttl_seconds integer
) returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  last_sent timestamptz;
begin
  if p_ttl_seconds < 30 or p_ttl_seconds > 900 then
    raise exception 'invalid ttl';
  end if;

  delete from customer_auth_challenges where created_at < now() - interval '1 day';

  perform pg_advisory_xact_lock(hashtext('customer_auth:' || coalesce(p_phone, p_ip_hash)));

  if p_phone is not null then
    select max(created_at) into last_sent from customer_auth_challenges
      where phone = p_phone and status <> 'failed';
    if last_sent > now() - interval '30 seconds' then
      return 'cooldown';
    end if;
    if (select count(*) from customer_auth_challenges
        where phone = p_phone and status <> 'failed' and created_at > now() - interval '1 hour') >= 5 then
      return 'rate_limited';
    end if;
  end if;

  if (select count(*) from customer_auth_challenges
      where ip_hash = p_ip_hash and created_at > now() - interval '1 hour') >= 20 then
    return 'rate_limited';
  end if;

  insert into customer_auth_challenges (id, channel, phone, ip_hash, code_hash, expires_at)
    values (p_id, p_channel, p_phone, p_ip_hash, p_code_hash, now() + make_interval(secs => p_ttl_seconds));
  return 'created';
end;
$$;

-- Records one verification attempt; returns the challenge only while it can still be tried.
create or replace function public.customer_auth_register_attempt(p_id uuid)
returns table (channel text, phone text, code_hash text, provider_ref text)
language sql
security definer
set search_path = public
as $$
  update customer_auth_challenges c
     set attempts = c.attempts + 1
   where c.id = p_id
     and c.status = 'pending'
     and c.channel in ('sms', 'whatsapp')
     and c.expires_at > now()
     and c.attempts < 5
  returning c.channel, c.phone, c.code_hash, c.provider_ref;
$$;

revoke all on function public.customer_auth_create_challenge(uuid, text, text, text, text, integer) from public, anon, authenticated;
revoke all on function public.customer_auth_register_attempt(uuid) from public, anon, authenticated;
grant execute on function public.customer_auth_create_challenge(uuid, text, text, text, text, integer) to service_role;
grant execute on function public.customer_auth_register_attempt(uuid) to service_role;
