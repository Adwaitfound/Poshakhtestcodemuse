create or replace view public.tailor_stock_commitments as
with floor_lines as (
  select
    case when batch.platform = 'Amazon' then 'Amazon' else 'Shopify' end as platform,
    regexp_replace(trim(batch.order_number), '^#', '') as order_number,
    batch.outfit_id as product_id,
    event.size,
    sum(event.quantity_delta)::integer as quantity,
    min(event.created_at) as created_at
  from public.tailor_stock_events event
  join public.tailor_production_batches batch on batch.id = event.metadata->>'batchId'
  where event.event_type = 'qc_receipt' and batch.platform <> 'Myntra'
    and nullif(trim(batch.order_number), '') is not null
  group by 1, 2, 3, 4
), order_lines as (
  select orders.order_id, orders.platform, orders.order_number, reservation.product_id,
    reservation.size, reservation.quantity - reservation.dispatched_quantity as quantity,
    orders.created_at
  from public.tailor_order_links orders
  join public.tailor_order_reservations reservation on reservation.order_id = orders.order_id
  where orders.state = 'reserved' and reservation.quantity > reservation.dispatched_quantity
), commitments as (
  select orders.order_id,
    coalesce(demand.platform, floor.platform) as platform,
    coalesce(demand.order_number, floor.order_number) as order_number,
    coalesce(demand.product_id, floor.product_id) as product_id,
    coalesce(demand.size, floor.size) as size,
    greatest(coalesce(demand.quantity, 0), greatest(coalesce(floor.quantity, 0) - coalesce(reservation.dispatched_quantity, 0), 0)) as quantity,
    greatest(coalesce(floor.quantity, 0) - coalesce(reservation.dispatched_quantity, 0), 0) as received_quantity,
    least(demand.created_at, floor.created_at) as created_at
  from order_lines demand
  full join floor_lines floor on floor.platform = demand.platform and floor.order_number = demand.order_number
    and floor.product_id = demand.product_id and floor.size = demand.size
  left join public.tailor_order_links orders on orders.platform = coalesce(demand.platform, floor.platform)
    and orders.order_number = coalesce(demand.order_number, floor.order_number)
  left join public.tailor_order_reservations reservation on reservation.order_id = orders.order_id
    and reservation.product_id = coalesce(demand.product_id, floor.product_id) and reservation.size = coalesce(demand.size, floor.size)
  where orders.state is null or orders.state = 'reserved'
), allocations as (
  select commitments.*,
    coalesce((product."stockBreakdown"->>commitments.size)::integer, 0) as physical,
    coalesce(sum(commitments.quantity) over (partition by commitments.product_id, commitments.size
      order by (commitments.received_quantity > 0) desc, commitments.created_at, commitments.platform, commitments.order_number
      rows between unbounded preceding and 1 preceding), 0) as preceding_quantity
  from commitments
  join public.fabrics product on product.id::text = commitments.product_id
  where commitments.quantity > 0
)
select order_id, platform, order_number, product_id, size, quantity,
  least(quantity, greatest(physical - preceding_quantity, 0))::integer as allocated_quantity
from allocations;

revoke all on public.tailor_stock_commitments from anon, authenticated;
grant select on public.tailor_stock_commitments to service_role;

do $$
declare
  definition text := pg_get_functiondef('public.tailor_apply_stock(text,text,text,numeric,text,text,text,jsonb)'::regprocedure);
  anchor text := 'available := coalesce((breakdown->>p_size)::numeric, 0);';
  update_anchor text := E'update public.fabrics set "stockBreakdown" = jsonb_set(breakdown, array[p_size], to_jsonb(available + p_delta)), "updatedAt" = now()\n      where id = product.id;';
begin
  if position('Stock is committed to another order' in definition) = 0 then
    if position(anchor in definition) = 0 or position(update_anchor in definition) = 0 then raise exception 'Stock writer guard anchor not found'; end if;
    definition := replace(definition, 'piece integer;', E'piece integer;\n  prior_stock_order text;');
    definition := replace(definition, anchor, anchor || E'\n    prior_stock_order := current_setting(''poshakh.stock_order'',true);\n    perform set_config(''poshakh.stock_order'',p_reference,true);\n    if p_delta < 0 and available + p_delta >= 0 and available + p_delta < (select coalesce(sum(allocated_quantity),0) from public.tailor_stock_commitments where product_id = p_product and size = p_size and order_id is distinct from p_reference) then\n      raise exception ''Stock is committed to another order; use available stock or complete that order first'';\n    end if;');
    definition := replace(definition, update_anchor, update_anchor || E'\n    perform set_config(''poshakh.stock_order'',coalesce(prior_stock_order,''''),true);');
    execute definition;
  end if;
end;
$$;

do $$
declare
  definition text := pg_get_functiondef('public.tailor_sync_order(text,jsonb,boolean,text,boolean)'::regprocedure);
  anchor text := E'select coalesce(sum(greatest(res.quantity - res.dispatched_quantity,0)),0) into other_demand\n        from public.tailor_order_reservations res join public.tailor_order_links orders on orders.order_id = res.order_id\n        where res.product_id = reservation.product_id and res.size = reservation.size and res.order_id <> p_order_id and orders.state = ''reserved'';\n      amount := greatest(0,reservation.quantity - reservation.dispatched_quantity - greatest(available - other_demand,0));';
begin
  if position('from public.tailor_stock_commitments' in definition) = 0 then
    if position(anchor in definition) = 0 then raise exception 'Order shortage allocation anchor not found'; end if;
    definition := replace(definition, anchor, E'select coalesce(sum(allocated_quantity),0) into available from public.tailor_stock_commitments\n        where product_id = reservation.product_id and size = reservation.size and order_id = p_order_id;\n      amount := greatest(0,reservation.quantity - reservation.dispatched_quantity - available);');
    execute definition;
  end if;
end;
$$;

create or replace function public.tailor_guard_reserved_stock()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  commitment record;
  actor_order text := nullif(current_setting('poshakh.stock_order', true), '');
begin
  for commitment in select size, sum(allocated_quantity) as held
    from public.tailor_stock_commitments
    where product_id = old.id::text and (actor_order is null or order_id is distinct from actor_order)
    group by size
  loop
    if coalesce((new."stockBreakdown"->>commitment.size)::numeric, 0) < commitment.held then
      raise exception 'Stock is committed to another order; dispatch its order or release its reservation first';
    end if;
  end loop;
  return new;
end;
$$;

revoke all on function public.tailor_guard_reserved_stock() from public, anon, authenticated;
drop trigger if exists tailor_guard_reserved_stock on public.fabrics;
create trigger tailor_guard_reserved_stock before update of "stockBreakdown" on public.fabrics
for each row when (old."stockBreakdown" is distinct from new."stockBreakdown")
execute function public.tailor_guard_reserved_stock();

create or replace function public.tailor_stock_availability()
returns jsonb language sql stable security definer set search_path = public as $$
  with sizes as (
    select product.id::text as product_id, size.key as size
    from public.fabrics product cross join lateral jsonb_object_keys(coalesce(product."stockBreakdown", '{}')) as size(key)
    where product.type = 'outfit'
    union select product_id, size from public.tailor_stock_commitments
  ), counts as (
    select sizes.product_id, sizes.size,
      greatest(coalesce((product."stockBreakdown"->>sizes.size)::numeric,0),0) as physical,
      coalesce(sum(commitment.quantity),0) as committed,
      coalesce(jsonb_agg(to_jsonb(commitment) order by commitment.platform, commitment.order_number)
        filter (where commitment.product_id is not null), '[]') as orders
    from sizes join public.fabrics product on product.id::text = sizes.product_id
    left join public.tailor_stock_commitments commitment on commitment.product_id = sizes.product_id and commitment.size = sizes.size
    group by sizes.product_id, sizes.size, product."stockBreakdown"
  ), products as (
    select product_id, jsonb_object_agg(size, jsonb_build_object(
      'physical',physical,'reserved',least(physical,committed),'available',greatest(physical-committed,0),
      'awaitingProduction',greatest(committed-physical,0),'committed',committed,'orders',orders)) as sizes
    from counts group by product_id
  )
  select coalesce(jsonb_object_agg(product_id,sizes),'{}') from products;
$$;

revoke all on function public.tailor_stock_availability() from public, anon, authenticated;
grant execute on function public.tailor_stock_availability() to service_role;

notify pgrst, 'reload schema';