-- Store-stock photos on fc_fabrics are still inline, and checkout copies them into bill lines inside the database.
-- The checkout API registers those photos for the order first; these triggers swap each registered inline copy for
-- its stored /api/fc/order-media reference before the inline-media guards run. Unregistered images stay inline and
-- are still rejected by the guards.
begin;
set local lock_timeout = '5s';

create or replace function public.offline_order_inline_media_refs(p_value jsonb, p_order_id text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  body text;
  found text[];
  digest text;
  asset_id uuid;
begin
  if p_value is null or p_order_id is null then return p_value; end if;
  body := p_value::text;
  if body not like '%data:image/%' then return p_value; end if;
  for found in
    select distinct m from regexp_matches(body, '(data:image/(?:jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2}))', 'g') m
  loop
    begin
      digest := encode(sha256(decode(found[2], 'base64')), 'hex');
    exception when others then
      continue;
    end;
    select id into asset_id from public.offline_order_media_assets where order_id = p_order_id and sha256 = digest;
    if asset_id is not null then
      body := replace(body, '"' || found[1] || '"', '"/api/fc/order-media/' || asset_id || '"');
    end if;
  end loop;
  return body::jsonb;
end;
$$;
revoke all on function public.offline_order_inline_media_refs(jsonb, text) from public, anon, authenticated, service_role;

create or replace function public.attach_offline_order_media_refs()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_table_name = 'offline_orders' then
    if tg_op = 'UPDATE' and current_setting('poshakh.order_media_migration', true) = old.id then return new; end if;
    new.data := public.offline_order_inline_media_refs(new.data, new.id);
  else
    new.request := public.offline_order_inline_media_refs(new.request, new.order_id);
    new.before_data := public.offline_order_inline_media_refs(new.before_data, new.order_id);
    new.after_data := public.offline_order_inline_media_refs(new.after_data, new.order_id);
  end if;
  return new;
end;
$$;
revoke all on function public.attach_offline_order_media_refs() from public, anon, authenticated, service_role;

-- Same-event triggers fire in name order; "a0_" sorts before every existing trigger, including the guards.
drop trigger if exists a0_offline_order_media_refs on public.offline_orders;
create trigger a0_offline_order_media_refs before insert or update of data on public.offline_orders
for each row execute function public.attach_offline_order_media_refs();
drop trigger if exists a0_offline_order_change_media_refs on public.offline_order_changes;
create trigger a0_offline_order_change_media_refs before insert or update on public.offline_order_changes
for each row execute function public.attach_offline_order_media_refs();
drop trigger if exists a0_offline_tailoring_action_media_refs on public.offline_tailoring_actions;
create trigger a0_offline_tailoring_action_media_refs before insert or update on public.offline_tailoring_actions
for each row execute function public.attach_offline_order_media_refs();

commit;
