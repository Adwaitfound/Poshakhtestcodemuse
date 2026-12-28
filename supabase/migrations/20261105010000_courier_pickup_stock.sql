begin;
set local lock_timeout = '5s';

create table public.courier_stock_settings (
  id boolean primary key default true check(id),
  enabled boolean not null default false,
  enabled_at timestamptz,
  updated_by text,
  updated_at timestamptz not null default now()
);
insert into public.courier_stock_settings(id) values(true);
create table public.courier_stock_eligible (
  order_id text primary key
);
create table public.courier_tracking_events (
  id uuid primary key default gen_random_uuid(),
  event_key text not null unique,
  payload jsonb not null,
  state text not null default 'pending' check(state in ('pending','processed','ignored')),
  error text,
  received_at timestamptz not null default now()
);
create table public.courier_stock_shipments (
  awb text primary key,
  order_id text not null,
  lines jsonb not null,
  event_id uuid not null references public.courier_tracking_events(id),
  created_at timestamptz not null default now()
);
create index courier_stock_shipments_order_idx on public.courier_stock_shipments(order_id);
create index courier_tracking_pending_idx on public.courier_tracking_events(received_at desc) where state='pending';
alter table public.courier_stock_settings enable row level security;
alter table public.courier_stock_eligible enable row level security;
alter table public.courier_tracking_events enable row level security;
alter table public.courier_stock_shipments enable row level security;
revoke all on public.courier_stock_settings,public.courier_stock_eligible,public.courier_tracking_events,public.courier_stock_shipments from public,anon,authenticated;
grant select on public.courier_stock_settings,public.courier_stock_shipments to service_role;
grant select,insert,update on public.courier_tracking_events to service_role;

create function public.configure_courier_stock(p_enabled boolean,p_actor text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare settings public.courier_stock_settings;
begin
  select * into settings from public.courier_stock_settings where id for update;
  if p_enabled is null or nullif(btrim(p_actor),'') is null then raise exception 'An explicit setting and actor are required'; end if;
  if p_enabled=settings.enabled then return to_jsonb(settings); end if;
  if not p_enabled and exists(select 1 from public.courier_stock_shipments s join public.production_orders o on o.id::text=s.order_id where o."stockDeductedAt" is null) then
    raise exception 'Complete or reconcile partial courier shipments before disabling pickup-based stock';
  end if;
  if p_enabled then
    insert into public.courier_stock_eligible(order_id)
      select id::text from public.production_orders
      where platform='Shopify' and "stockDeductedAt" is null
        and coalesce(status,'') not in ('Cancelled','Delivered','In Transit','Order Shipped (Completed)')
        and upper(coalesce("fulfillmentStatus",'')) not in ('FULFILLED','SHIPPED')
      on conflict do nothing;
  end if;
  update public.courier_stock_settings set enabled=p_enabled,
    enabled_at=case when p_enabled then now() else enabled_at end,updated_by=p_actor,updated_at=now() where id returning * into settings;
  return to_jsonb(settings);
end;
$$;

create function public.apply_courier_pickup_stock(p_event uuid,p_order text,p_awb text,p_lines jsonb,p_expected jsonb)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  settings public.courier_stock_settings;
  order_row public.production_orders;
  event public.courier_tracking_events;
  prior public.courier_stock_shipments;
  line jsonb;
  total numeric;
  expected numeric;
  complete boolean := true;
begin
  select * into settings from public.courier_stock_settings where id for share;
  if not settings.enabled then raise exception 'Pickup-based stock deduction is disabled'; end if;
  select * into order_row from public.production_orders where id::text=p_order for update;
  if not found or order_row.platform<>'Shopify' then raise exception 'Expected one Shopify order'; end if;
  select * into event from public.courier_tracking_events where id=p_event for update;
  if not found or event.payload->>'awb' is distinct from p_awb then raise exception 'Tracking event AWB mismatch'; end if;
  if coalesce(event.payload->>'is_return','0') not in ('0','false')
    or upper(coalesce(event.payload->>'shipment_status','')) ~ '(RTO|RETURN|CANCEL)'
    or upper(coalesce(event.payload->>'current_status','')) not in ('PICKED UP','IN TRANSIT','PICKED_UP','IN_TRANSIT','PICKED-UP','IN-TRANSIT') then
    raise exception 'An outbound pickup or transit event is required';
  end if;
  if order_row.status='Cancelled' then raise exception 'Cancelled order requires manual reconciliation'; end if;
  select * into prior from public.courier_stock_shipments where awb=p_awb;
  if found then
    if prior.order_id<>p_order or prior.lines<>p_lines then raise exception 'AWB was already processed with different order items'; end if;
    update public.courier_tracking_events set state='processed',error=null where id=p_event;
    return jsonb_build_object('state','already_processed');
  end if;
  if order_row."stockDeductedAt" is not null or exists(select 1 from public.tailor_order_links where order_id=p_order and state in ('legacy','dispatched')) then
    update public.courier_tracking_events set state='ignored',error='Stock already processed before courier tracking' where id=p_event;
    return jsonb_build_object('state','already_deducted');
  end if;
  if exists(select 1 from public.tailor_order_reservations where order_id=p_order and dispatched_quantity>0)
    or exists(select 1 from public.tailor_order_links where order_id=p_order and dispatch_basis='Dispatch reversed manually') then
    raise exception 'Prior partial or reversed dispatch needs manual reconciliation before courier stock';
  end if;
  if not exists(select 1 from public.courier_stock_eligible where order_id=p_order)
    and (order_row."createdAt" is null or order_row."createdAt"::timestamptz<settings.enabled_at) then
    raise exception 'Historical order outside pickup-stock cutover; review manually instead of replaying stock';
  end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_typeof(p_expected) is distinct from 'array'
    or jsonb_array_length(p_lines)=0 or jsonb_array_length(p_expected)=0 then raise exception 'Verified shipment and order quantities required'; end if;
  if exists(select 1 from jsonb_array_elements(p_lines) l group by l->>'productId',l->>'size' having count(*)>1)
    or exists(select 1 from jsonb_array_elements(p_expected) l group by l->>'productId',l->>'size' having count(*)>1) then raise exception 'Duplicate stock lines must be grouped'; end if;
  for line in select value from jsonb_array_elements(p_expected || p_lines) loop
    if nullif(btrim(line->>'productId'),'') is null or nullif(btrim(line->>'size'),'') is null
      or coalesce((line->>'quantity')::numeric,0)<=0 or (line->>'quantity')::numeric<>trunc((line->>'quantity')::numeric)
      or (line->>'quantity')::numeric>10000 then raise exception 'Invalid product, size or quantity'; end if;
  end loop;
  if exists(select 1 from public.courier_stock_shipments s, lateral jsonb_array_elements(s.lines) l
    where s.order_id=p_order and not exists(select 1 from jsonb_array_elements(p_expected) e
      where e->>'productId'=l->>'productId' and e->>'size'=l->>'size')) then
    raise exception 'Previously picked-up products cannot be removed or remapped; reconcile manually';
  end if;
  for line in select value from jsonb_array_elements(p_lines) loop
    select (e->>'quantity')::numeric into expected from jsonb_array_elements(p_expected) e
      where e->>'productId'=line->>'productId' and e->>'size'=line->>'size';
    select coalesce(sum((l->>'quantity')::numeric),0) into total from public.courier_stock_shipments s,
      lateral jsonb_array_elements(s.lines) l where s.order_id=p_order and l->>'productId'=line->>'productId' and l->>'size'=line->>'size';
    if expected is null or total+(line->>'quantity')::numeric>expected then raise exception 'Shipment exceeds remaining order quantity'; end if;
  end loop;
  insert into public.courier_stock_shipments(awb,order_id,lines,event_id) values(p_awb,p_order,p_lines,p_event);
  for line in select value from jsonb_array_elements(p_lines) order by value->>'productId',value->>'size' loop
    perform public.tailor_apply_stock('courier:' || p_awb || ':' || (line->>'productId') || ':' || (line->>'size'),
      line->>'productId',line->>'size',-(line->>'quantity')::numeric,'dispatch',p_order,'Shiprocket pickup',
      jsonb_build_object('awb',p_awb,'trackingEventId',p_event));
  end loop;
  for line in select value from jsonb_array_elements(p_expected) loop
    select coalesce(sum((l->>'quantity')::numeric),0) into total from public.courier_stock_shipments s,
      lateral jsonb_array_elements(s.lines) l where s.order_id=p_order and l->>'productId'=line->>'productId' and l->>'size'=line->>'size';
    if total<>(line->>'quantity')::numeric then complete := false; end if;
  end loop;
  if complete then
    update public.production_orders set "stockDeductedAt"=now(),"updatedAt"=now() where id=order_row.id;
  end if;
  update public.courier_tracking_events set state='processed',error=null where id=p_event;
  return jsonb_build_object('state',case when complete then 'dispatched' else 'partially_dispatched' end);
end;
$$;

do $$
declare
  definition text := pg_get_functiondef('public.tailor_sync_order(text,jsonb,boolean,text,boolean)'::regprocedure);
  anchor text := '  if not p_dispatch then return jsonb_build_object(''state'',''unreserved''); end if;';
begin
  if position(anchor in definition)=0 then raise exception 'Stock dispatch guard anchor missing'; end if;
  definition := replace(definition,anchor,anchor || $guard$
  if order_row.platform='Shopify' and (
    exists(select 1 from public.courier_stock_settings where id and enabled)
    or exists(select 1 from public.courier_stock_shipments where order_id=p_order_id)
  ) then return jsonb_build_object('state','awaiting_courier_pickup'); end if;
$guard$);
  execute definition;
end;
$$;
do $$
declare
  definition text := pg_get_functiondef('public.tailor_dispatch_order(text,text,jsonb,text)'::regprocedure);
  anchor text := '  select * into order_row from public.production_orders where id::text = p_order_id for update;';
begin
  if position(anchor in definition)=0 then raise exception 'Manual dispatch guard anchor missing'; end if;
  definition := replace(definition,anchor,anchor || $guard$
  if order_row.platform='Shopify' and (
    exists(select 1 from public.courier_stock_settings where id and enabled)
    or exists(select 1 from public.courier_stock_shipments where order_id=p_order_id)
  ) then raise exception 'This order uses courier pickup stock; reconcile its tracking update instead of dispatching manually'; end if;
$guard$);
  execute definition;
end;
$$;
revoke all on function public.configure_courier_stock(boolean,text),public.apply_courier_pickup_stock(uuid,text,text,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.configure_courier_stock(boolean,text),public.apply_courier_pickup_stock(uuid,text,text,jsonb,jsonb) to service_role;
commit;
