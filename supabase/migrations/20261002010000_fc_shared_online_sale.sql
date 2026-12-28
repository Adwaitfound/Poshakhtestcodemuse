create or replace function public.fc_sell_online_stock(
  p_order_id uuid,
  p_customer_name text,
  p_phone text,
  p_items jsonb,
  p_paid numeric,
  p_payment_mode text,
  p_performed_by text
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  requested record;
  product public.fabrics%rowtype;
  physical_unit public.inventory_units%rowtype;
  size_stock jsonb;
  available numeric;
  price numeric;
  total numeric := 0;
  paid numeric;
  sale_items jsonb := '[]'::jsonb;
  sale jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_order_id::text, 0));
  select data into sale from public.offline_orders where id = p_order_id;
  if found then return sale; end if;
  if nullif(trim(p_customer_name), '') is null then raise exception 'Customer name is required'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' then raise exception 'Items must be an array'; end if;
  if jsonb_array_length(p_items) < 1 or jsonb_array_length(p_items) > 100 then raise exception 'Select 1 to 100 items'; end if;
  if exists (
    select 1 from jsonb_array_elements(p_items) entry
    where coalesce((entry->>'qty')::numeric, 0) <= 0
      or (entry->>'qty')::numeric <> trunc((entry->>'qty')::numeric)
      or coalesce(entry->>'stockId', '') not like 'online_outfit:%'
      or nullif(trim(entry->>'size'), '') is null
  ) then raise exception 'Each item needs an Online product, size, and positive whole quantity'; end if;

  for requested in
    select substring(entry->>'stockId' from 15) as product_id,
      trim(entry->>'size') as size, sum((entry->>'qty')::numeric) as qty
    from jsonb_array_elements(p_items) entry
    group by 1, 2 order by 1, 2
  loop
    select * into product from public.fabrics where id = requested.product_id for update;
    if not found then raise exception 'Online item was not found'; end if;
    if lower(coalesce(product.type, '')) = 'fabric' then raise exception 'Select a readymade item, not a fabric roll'; end if;
    size_stock := coalesce(product."stockBreakdown", '{}'::jsonb);
    available := coalesce((size_stock->>requested.size)::numeric, 0);
    if requested.qty > available then
      raise exception '% size %: only % available', product.name, requested.size, available;
    end if;
    price := coalesce(product."sellingPrice", 0);
    if price < 0 then raise exception 'Selling price cannot be negative'; end if;
    update public.fabrics set "stockBreakdown" = jsonb_set(size_stock, array[requested.size], to_jsonb(available - requested.qty))
      where id = product.id;
    total := total + price * requested.qty;
    sale_items := sale_items || jsonb_build_array(jsonb_build_object(
      'stockId', 'online_outfit:' || product.id, 'productId', product.id,
      'itemName', product.name, 'size', requested.size, 'qty', requested.qty,
      'price', price, 'stockSource', 'online'
    ));

    for physical_unit in
      select * from public.inventory_units
      where product_id = product.id and location_type = 'online'
        and size = requested.size and status in ('available', 'back_room')
        and unit_type not in ('fabric_roll', 'fabric_cut')
      order by created_at, id limit requested.qty::integer for update
    loop
      perform public.record_inventory_event(
        p_barcode => physical_unit.barcode, p_event_type => 'sold',
        p_quantity_delta => -physical_unit.current_quantity,
        p_reference_type => 'offline_order', p_reference_id => p_order_id::text,
        p_performed_by => p_performed_by,
        p_reason => 'PoshakhFC sale from shared Online stock'
      );
    end loop;
  end loop;

  paid := coalesce(p_paid, total);
  if paid < 0 or paid > total then raise exception 'Payment must be between zero and the total'; end if;
  sale := jsonb_build_object(
    'orderNumber', 'FC-R-' || left(p_order_id::text, 8), 'orderType', 'readymade',
    'customerName', trim(p_customer_name), 'phone', coalesce(p_phone, ''),
    'items', sale_items, 'totalAmount', total, 'totalBill', total,
    'paidAmount', paid, 'advancePaid', paid, 'balanceAmount', total - paid,
    'balanceDue', total - paid, 'paymentMode', p_payment_mode,
    'status', case when paid = total then 'Paid' else 'Partial' end,
    'stockSource', 'online', 'createdBy', p_performed_by, 'createdAt', now()
  );
  insert into public.offline_orders(id, data, created_at) values (p_order_id, sale, now());
  return sale;
end;
$$;

revoke all on function public.fc_sell_online_stock(uuid, text, text, jsonb, numeric, text, text) from public;
grant execute on function public.fc_sell_online_stock(uuid, text, text, jsonb, numeric, text, text) to service_role;