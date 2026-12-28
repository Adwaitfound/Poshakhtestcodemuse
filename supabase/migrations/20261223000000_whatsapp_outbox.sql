begin;

-- Customer WhatsApp updates (sent through Bitespeed). The trigger only queues; the app sends.
-- One row per order and message kind, so a status flip-flop never messages the customer twice.
create table if not exists public.whatsapp_outbox (
  id bigint generated always as identity primary key,
  order_id text not null,
  kind text not null check (kind in ('bill_receipt', 'trial', 'ready', 'delivered')),
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'failed', 'skipped')),
  attempts integer not null default 0,
  detail text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  sent_at timestamptz,
  unique (order_id, kind)
);

create index if not exists whatsapp_outbox_pending_idx on public.whatsapp_outbox (status, id) where status in ('pending', 'failed', 'sending');
alter table public.whatsapp_outbox enable row level security;
revoke all on public.whatsapp_outbox from anon, authenticated;

-- Which customer updates an order currently qualifies for (tailoring only; product bills just get a receipt).
create or replace function public.whatsapp_order_kinds(p_data jsonb)
returns text[] language plpgsql immutable set search_path = public as $$
declare
  v_status text := coalesce(p_data->>'status', '');
  v_total integer := 0;
  v_ready integer := 0;
  v_delivered integer := 0;
  kinds text[] := '{}';
begin
  if p_data is null or v_status = 'Cancelled' or coalesce(p_data->>'billKind', '') = 'product' then return kinds; end if;
  select count(*),
    count(*) filter (where g->>'tailoringStage' in ('Ready', 'Delivered')),
    count(*) filter (where g->>'tailoringStage' = 'Delivered')
  into v_total, v_ready, v_delivered
  from jsonb_array_elements(case when jsonb_typeof(p_data->'garments') = 'array' then p_data->'garments' else '[]'::jsonb end) g
  where g ? 'tailoringStage';
  if v_status = 'Trial' then kinds := array_append(kinds, 'trial'); end if;
  if v_status = 'Ready' or (v_total > 0 and v_ready = v_total and v_delivered < v_total) then kinds := array_append(kinds, 'ready'); end if;
  if v_status = 'Delivered' or (v_total > 0 and v_delivered = v_total) then kinds := array_append(kinds, 'delivered'); end if;
  return kinds;
end $$;

create or replace function public.queue_whatsapp_order_updates()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  v_new text[];
  v_old text[] := '{}';
  v_kind text;
  v_queued boolean := false;
  v_secret text;
  v_phone text := coalesce(nullif(new.data->>'phone', ''), new.phone, '');
begin
  begin
    if length(regexp_replace(v_phone, '\D', '', 'g')) < 10 then return new; end if;
    v_new := public.whatsapp_order_kinds(new.data);
    if tg_op = 'INSERT' then
      if coalesce(new.data->>'status', '') <> 'Cancelled' and coalesce(new.data->>'appIntakeKind', '') <> 'quote'
        and coalesce(nullif(substring(coalesce(new.data->>'totalBill', new.data->>'totalAmount', '') from '^[0-9]+(?:\.[0-9]+)?$'), '')::numeric, 0) > 0 then
        v_new := array_append(v_new, 'bill_receipt');
      end if;
    else
      v_old := public.whatsapp_order_kinds(old.data);
    end if;
    foreach v_kind in array v_new loop
      if not v_kind = any(v_old) then
        insert into public.whatsapp_outbox(order_id, kind) values (new.id::text, v_kind) on conflict (order_id, kind) do nothing;
        v_queued := v_queued or found;
      end if;
    end loop;
    -- Instant send: only after the owner stores the app's cron secret in Vault and enables pg_net.
    if v_queued and to_regnamespace('net') is not null and to_regnamespace('vault') is not null then
      select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'whatsapp_outbox_kick' limit 1;
      if v_secret is not null then
        perform net.http_get(url := 'https://app.poshakhfabrics.com/api/whatsapp/outbox',
          headers := jsonb_build_object('Authorization', 'Bearer ' || v_secret), timeout_milliseconds := 5000);
      end if;
    end if;
  exception when others then
    -- Billing must never fail because of a WhatsApp notification.
    raise warning 'WhatsApp queue skipped for order %: %', new.id, sqlerrm;
  end;
  return new;
end $$;

revoke all on function public.queue_whatsapp_order_updates() from public, anon, authenticated;
drop trigger if exists queue_whatsapp_order_updates on public.offline_orders;
create trigger queue_whatsapp_order_updates
after insert or update of data on public.offline_orders
for each row execute function public.queue_whatsapp_order_updates();

-- A customer replying STOP on WhatsApp stops WhatsApp marketing only; ads/email consent is unchanged.
create or replace function public.record_whatsapp_stop(p_phone text, p_source text)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_id uuid;
begin
  update public.marketing_contacts set whatsapp_opt_in = false, updated_at = now()
    where phone = p_phone and whatsapp_opt_in returning id into v_id;
  if v_id is null then return false; end if;
  insert into public.marketing_consent_events(contact_id, channel, granted, source, recorded_by)
    values (v_id, 'whatsapp', false, coalesce(nullif(trim(p_source), ''), 'whatsapp_stop_reply'), 'Customer (WhatsApp reply)');
  return true;
end $$;

revoke all on function public.record_whatsapp_stop(text, text) from public, anon, authenticated;
grant execute on function public.record_whatsapp_stop(text, text) to service_role;

notify pgrst, 'reload schema';

commit;
