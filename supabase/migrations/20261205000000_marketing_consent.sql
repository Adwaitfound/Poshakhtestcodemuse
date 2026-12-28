begin;

-- One row per person (keyed by normalised phone) with per-channel marketing consent.
-- Amazon buyer data must never be added here: Amazon only permits fulfilment use.
create table if not exists public.marketing_contacts (
  id uuid primary key default gen_random_uuid(),
  phone text unique check (phone is null or phone ~ '^\+[1-9][0-9]{7,14}$'),
  email text unique check (email is null or email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  name text check (name is null or length(name) <= 120),
  sources text[] not null default '{}' check (not ('amazon' = any(sources))),
  offline_customer_id text,
  shopify_customer_id text,
  whatsapp_opt_in boolean not null default false,
  email_opt_in boolean not null default false,
  ads_opt_in boolean not null default false,
  consent_source text,
  consent_recorded_by text,
  consent_at timestamptz,
  opted_out_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (phone is not null or email is not null)
);

create table if not exists public.marketing_consent_events (
  id bigint generated always as identity primary key,
  contact_id uuid not null references public.marketing_contacts(id) on delete cascade,
  channel text not null check (channel in ('whatsapp', 'email', 'ads', 'all')),
  granted boolean not null,
  source text not null,
  recorded_by text not null,
  created_at timestamptz not null default now()
);

create index if not exists marketing_contacts_offline_customer_idx on public.marketing_contacts(offline_customer_id);
create index if not exists marketing_consent_events_contact_idx on public.marketing_consent_events(contact_id, created_at desc);

alter table public.marketing_contacts enable row level security;
alter table public.marketing_consent_events enable row level security;
revoke all on public.marketing_contacts, public.marketing_consent_events from anon, authenticated;

create or replace function public.record_marketing_consent(p_request jsonb, p_actor text)
returns public.marketing_contacts language plpgsql security definer set search_path=public as $$
declare
  v_phone text := nullif(trim(p_request->>'phone'), '');
  v_email text := lower(nullif(trim(p_request->>'email'), ''));
  v_source text := coalesce(nullif(trim(p_request->>'source'), ''), 'unknown');
  v_whatsapp boolean := coalesce((p_request->>'whatsapp')::boolean, false);
  v_email_opt boolean := coalesce((p_request->>'email_opt_in')::boolean, false);
  v_ads boolean := coalesce((p_request->>'ads')::boolean, false);
  v_withdraw boolean := coalesce((p_request->>'withdraw')::boolean, false);
  v_origin text := nullif(trim(p_request->>'origin'), '');
  row_data public.marketing_contacts;
begin
  if nullif(trim(p_actor), '') is null then raise exception 'Actor required'; end if;
  if v_origin = 'amazon' then raise exception 'Amazon buyer data cannot be used for marketing'; end if;
  if v_phone is null and v_email is null then raise exception 'Phone or email required'; end if;
  perform pg_advisory_xact_lock(hashtextextended('marketing-contact:'||coalesce(v_phone, v_email), 0));
  select * into row_data from public.marketing_contacts
    where (v_phone is not null and phone = v_phone) or (v_email is not null and email = v_email)
    order by (phone = v_phone) desc nulls last limit 1 for update;
  if not found then
    insert into public.marketing_contacts(phone, email) values (v_phone, v_email) returning * into row_data;
  end if;
  update public.marketing_contacts set
    phone = coalesce(phone, v_phone),
    email = coalesce(email, case when not exists(select 1 from public.marketing_contacts c where c.email = v_email and c.id <> row_data.id) then v_email end),
    name = coalesce(nullif(trim(p_request->>'name'), ''), name),
    sources = case when v_origin is null or v_origin = any(sources) then sources else sources || v_origin end,
    offline_customer_id = coalesce(nullif(p_request->>'offlineCustomerId', ''), offline_customer_id),
    shopify_customer_id = coalesce(nullif(p_request->>'shopifyCustomerId', ''), shopify_customer_id),
    whatsapp_opt_in = case when v_withdraw then false else whatsapp_opt_in or v_whatsapp end,
    email_opt_in = case when v_withdraw then false else email_opt_in or v_email_opt end,
    ads_opt_in = case when v_withdraw then false else ads_opt_in or v_ads end,
    consent_source = case when v_withdraw or v_whatsapp or v_email_opt or v_ads then v_source else consent_source end,
    consent_recorded_by = case when v_withdraw or v_whatsapp or v_email_opt or v_ads then p_actor else consent_recorded_by end,
    consent_at = case when not v_withdraw and (v_whatsapp or v_email_opt or v_ads) then now() else consent_at end,
    opted_out_at = case when v_withdraw then now() when v_whatsapp or v_email_opt or v_ads then null else opted_out_at end,
    updated_at = now()
  where id = row_data.id returning * into row_data;
  if v_withdraw then
    insert into public.marketing_consent_events(contact_id, channel, granted, source, recorded_by) values (row_data.id, 'all', false, v_source, p_actor);
  else
    insert into public.marketing_consent_events(contact_id, channel, granted, source, recorded_by)
    select row_data.id, channel, true, v_source, p_actor
    from (values ('whatsapp', v_whatsapp), ('email', v_email_opt), ('ads', v_ads)) as granted(channel, yes) where yes;
  end if;
  return row_data;
end $$;

revoke all on function public.record_marketing_consent(jsonb, text) from public, anon, authenticated;
grant execute on function public.record_marketing_consent(jsonb, text) to service_role;

commit;
