create table if not exists public.offline_store_bill_counters (
  store_id text primary key check (store_id in ('fc', 'br')),
  last_number bigint not null default 0 check (last_number >= 0),
  updated_at timestamptz not null default now()
);

insert into public.offline_store_bill_counters(store_id, last_number)
values ('fc', 0), ('br', 0)
on conflict (store_id) do nothing;

alter table public.offline_store_bill_counters enable row level security;
revoke all on public.offline_store_bill_counters from public, anon, authenticated;
grant all on public.offline_store_bill_counters to service_role;

drop function if exists public.master_offline_sell_readymades(uuid,text,text,text,jsonb,numeric,text,text);

create or replace function public.master_offline_sell_readymades(
  p_order_id uuid,
  p_store_id text,
  p_customer_name text,
  p_phone text,
  p_items jsonb,
  p_paid numeric,
  p_payment_mode text,
  p_performed_by text,
  p_customer_id text default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  previous_bill jsonb;
  requested record;
  product public.fabrics%rowtype;
  store_product public.fc_fabrics%rowtype;
  store_data jsonb;
  physical_unit public.inventory_units%rowtype;
  scanned_barcode text;
  available numeric;
  committed numeric;
  remaining numeric;
  stock_size text;
  store_item_type text;
  shared_product boolean;
  price numeric;
  total numeric := 0;
  paid numeric;
  bill_number bigint;
  bill_prefix text;
  sale_items jsonb := '[]'::jsonb;
  sale jsonb;
  customer_data jsonb;
  customer_store_tags jsonb;
begin
  if p_order_id is null then raise exception 'A sale ID is required'; end if;
  if p_store_id not in ('fc', 'br') then raise exception 'Select Poshakh FC or Poshakh BR'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_order_id::text, 0));
  select data into previous_bill from public.offline_orders where id = p_order_id::text for update;
  if found then
    if coalesce(previous_bill->>'storeId', 'fc') <> p_store_id then raise exception 'Sale ID already belongs to another store'; end if;
    return previous_bill;
  end if;
  if nullif(trim(p_customer_name), '') is null then raise exception 'Customer name is required'; end if;
  if p_customer_id is not null then
    select data into customer_data from public.offline_customers where id = p_customer_id for update;
    if not found then raise exception 'Shared customer record was not found'; end if;
    customer_store_tags := case when jsonb_typeof(customer_data->'storeTags') = 'array' then customer_data->'storeTags' else '[]'::jsonb end;
    if not customer_store_tags ? p_store_id then customer_store_tags := customer_store_tags || jsonb_build_array(p_store_id); end if;
    update public.offline_customers set data = customer_data || jsonb_build_object(
      'storeTags', customer_store_tags,
      'createdFromStore', coalesce(customer_data->>'createdFromStore', p_store_id),
      'updatedAt', now()
    ) where id = p_customer_id;
  end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) < 1 or jsonb_array_length(p_items) > 100 then
    raise exception 'Select 1 to 100 items';
  end if;
  if exists (
    select 1 from jsonb_array_elements(p_items) entry
    where (coalesce(entry->>'stockId', '') not like 'online_outfit:%' and coalesce(entry->>'stockId', '') not like 'fc_fab:%')
      or coalesce((entry->>'qty')::numeric, 0) <= 0
      or jsonb_typeof(entry->'barcodes') is distinct from 'array'
      or jsonb_array_length(entry->'barcodes') = 0
      or (entry->>'stockId' like 'online_outfit:%' and (nullif(trim(entry->>'size'), '') is null or jsonb_array_length(entry->'barcodes') <> (entry->>'qty')::integer))
      or (entry->>'stockId' like 'fc_fab:%' and coalesce(entry->>'unitType', '') <> 'fabric_roll' and jsonb_array_length(entry->'barcodes') <> (entry->>'qty')::integer)
  ) then raise exception 'Every piece needs a matching scanned barcode; fabric rolls need a barcode and positive metres'; end if;
  if exists (
    select barcode_value from jsonb_array_elements(p_items) entry
      cross join lateral jsonb_array_elements_text(entry->'barcodes') barcode_value
    group by barcode_value having count(*) > 1
  ) then raise exception 'A barcode can only be sold once per bill'; end if;

  for requested in
    select entry->>'stockId' as stock_id,
      substring(entry->>'stockId' from case when entry->>'stockId' like 'online_outfit:%' then 15 else 8 end) as product_id,
      nullif(trim(entry->>'size'), '') as size,
      max(coalesce(entry->>'unitType', '')) as unit_type,
      sum((entry->>'qty')::numeric) as quantity,
      array_agg(barcode_value order by barcode_value) as barcodes
    from jsonb_array_elements(p_items) entry
      cross join lateral jsonb_array_elements_text(entry->'barcodes') barcode_value
    group by 1, 2, 3 order by 1, 2, 3
  loop
    if requested.stock_id like 'online_outfit:%' then
      shared_product := true;
      select * into product from public.fabrics where id::text = requested.product_id for update;
      if not found or lower(coalesce(product.type, '')) = 'fabric' then raise exception 'Readymade product was not found'; end if;
      stock_size := requested.size;
      available := coalesce((product."stockBreakdown"->>stock_size)::numeric, 0);
      if stock_size = 'quantity' then
        committed := 0;
      else
        select coalesce(sum(allocated_quantity), 0) into committed
          from public.tailor_stock_commitments where product_id = requested.product_id and size = stock_size;
      end if;
      if requested.quantity > greatest(available - committed, 0) then
        raise exception '% size %: only % unreserved pieces available', product.name, stock_size, greatest(available - committed, 0);
      end if;
      price := coalesce(product."sellingPrice", 0);
    else
      shared_product := false;
      select * into store_product from public.fc_fabrics where (id::text = requested.product_id or data->>'sourceFabricId' = requested.product_id) and store_id = p_store_id order by created_at limit 1 for update;
      if not found then raise exception 'Store item was not found'; end if;
      store_data := coalesce(store_product.data, '{}');
      store_item_type := lower(coalesce(store_data->>'itemType', 'other'));
      stock_size := requested.size;
      if store_item_type = 'fabric' then
        if requested.unit_type <> 'fabric_roll' then raise exception 'Scan a registered fabric roll'; end if;
        available := coalesce((store_data->>'stockMeters')::numeric, 0);
        if requested.quantity > available then raise exception '%: only % metres available', store_data->>'name', available; end if;
        price := coalesce(nullif(store_data->>'sellingPrice', '')::numeric, nullif(store_data->>'costPerMeter', '')::numeric * 4, 0);
      else
        available := coalesce((store_data->'stockBreakdown'->>stock_size)::numeric, (store_data->'sizeBreakdown'->>stock_size)::numeric, (store_data->>'quantity')::numeric, 0);
        if requested.quantity > available then raise exception '%: only % pieces available', store_data->>'name', available; end if;
        price := coalesce(nullif(store_data->>'sellingPrice', '')::numeric, nullif(store_data->>'costPrice', '')::numeric * 2, 0);
      end if;
    end if;
    if price < 0 then raise exception 'Selling price cannot be negative'; end if;

    for scanned_barcode in select unnest(requested.barcodes) order by 1 loop
      select * into physical_unit from public.inventory_units where inventory_units.barcode = scanned_barcode for update;
      if not found or physical_unit.status not in ('available', 'back_room', 'on_rack') then raise exception 'Barcode % is unavailable for sale', scanned_barcode; end if;
      if shared_product then
        if physical_unit.product_id is distinct from requested.product_id or physical_unit.size is distinct from stock_size
          or physical_unit.unit_type not in ('outfit', 'accessory', 'other') or physical_unit.location_type is distinct from p_store_id then
          raise exception 'Barcode % is unavailable for this store, product or size', scanned_barcode;
        end if;
      elsif (physical_unit.product_id is distinct from requested.product_id and physical_unit.product_id is distinct from store_product.data->>'sourceFabricId') or physical_unit.location_type is distinct from p_store_id
        or (store_item_type = 'fabric' and physical_unit.unit_type not in ('fabric_roll', 'fabric_cut'))
        or (store_item_type <> 'fabric' and physical_unit.unit_type not in ('outfit', 'accessory', 'other'))
        or (stock_size is not null and physical_unit.size is distinct from stock_size) then
        raise exception 'Barcode % is unavailable for this store item or size', scanned_barcode;
      end if;
    end loop;

    if shared_product then
      if stock_size = 'quantity' then
        update public.fabrics set "stockBreakdown" = jsonb_set(coalesce(product."stockBreakdown", '{}'), array[stock_size], to_jsonb(available - requested.quantity)), "updatedAt" = now()
          where id::text = requested.product_id;
      else
        update public.fabrics set "stockBreakdown" = jsonb_set(product."stockBreakdown", array[stock_size], to_jsonb(available - requested.quantity)), "updatedAt" = now()
          where id::text = requested.product_id;
      end if;
    elsif store_item_type = 'fabric' then
      update public.fc_fabrics set data = jsonb_set(store_data, '{stockMeters}', to_jsonb(available - requested.quantity))
        where id = store_product.id;
    elsif stock_size is not null and (store_data ? 'stockBreakdown' or store_data ? 'sizeBreakdown') then
      store_data := jsonb_set(coalesce(store_data->'stockBreakdown', store_data->'sizeBreakdown', '{}'), array[stock_size], to_jsonb(available - requested.quantity));
      update public.fc_fabrics set data = jsonb_set(jsonb_set(store_product.data, '{stockBreakdown}', store_data), '{sizeBreakdown}', store_data)
        where id = store_product.id;
    else
      update public.fc_fabrics set data = jsonb_set(store_data, '{quantity}', to_jsonb(available - requested.quantity))
        where id = store_product.id;
    end if;

    remaining := case when not shared_product and store_item_type = 'fabric' then requested.quantity else 0 end;
    for scanned_barcode in select unnest(requested.barcodes) order by 1 loop
      select * into physical_unit from public.inventory_units where inventory_units.barcode = scanned_barcode for update;
      if store_item_type = 'fabric' then
        price := coalesce(nullif(store_data->>'sellingPrice', '')::numeric, nullif(store_data->>'costPerMeter', '')::numeric * 4, 0);
        available := least(remaining, physical_unit.current_quantity);
        if available <= 0 then raise exception 'Barcode % has no remaining stock', scanned_barcode; end if;
        perform public.record_inventory_event(p_barcode => scanned_barcode,
          p_event_type => case when available = physical_unit.current_quantity then 'sold' else 'quantity_adjustment' end,
          p_quantity_delta => -available, p_reference_type => 'offline_bill', p_reference_id => p_order_id::text,
          p_performed_by => p_performed_by, p_reason => 'Offline store fabric sale', p_metadata => jsonb_build_object('storeId', p_store_id));
        remaining := remaining - available;
      else
        perform public.record_inventory_event(p_barcode => scanned_barcode, p_event_type => 'sold', p_quantity_delta => -1,
          p_reference_type => 'offline_bill', p_reference_id => p_order_id::text, p_performed_by => p_performed_by,
          p_reason => case when shared_product then 'Shared Readymade sale' else 'Offline store item sale' end,
          p_metadata => jsonb_build_object('storeId', p_store_id));
      end if;
    end loop;
    if not shared_product and store_item_type = 'fabric' and remaining > 0 then raise exception 'Scanned fabric roll quantities do not cover the billed metres'; end if;
    total := total + price * requested.quantity;
    sale_items := sale_items || jsonb_build_array(jsonb_build_object(
      'stockId', requested.stock_id, 'productId', requested.product_id,
      'itemName', case when shared_product then product.name else store_data->>'name' end,
      'size', requested.size, 'qty', requested.quantity, 'price', price,
      'stockSource', case when shared_product then 'shared_readymade' else p_store_id end,
      'barcodes', to_jsonb(requested.barcodes)
    ));
  end loop;

  paid := coalesce(p_paid, total);
  if paid < 0 or paid > total then raise exception 'Payment must be between zero and the total'; end if;
  insert into public.offline_store_bill_counters(store_id, last_number)
    values (p_store_id, 1)
    on conflict (store_id) do update set last_number = offline_store_bill_counters.last_number + 1, updated_at = now()
    returning last_number into bill_number;
  bill_prefix := case when p_store_id = 'fc' then 'FC-R-' else 'BR-R-' end;
  sale := jsonb_build_object(
    'orderNumber', bill_prefix || lpad(bill_number::text, 6, '0'),
    'orderType', 'readymade',
    'storeId', p_store_id,
    'storeName', case when p_store_id = 'fc' then 'Poshakh FC Offline' else 'Poshakh BR Offline' end,
    'customerName', trim(p_customer_name),
    'customerId', p_customer_id,
    'phone', coalesce(p_phone, ''),
    'items', sale_items,
    'totalAmount', total,
    'totalBill', total,
    'paidAmount', paid,
    'advancePaid', paid,
    'balanceAmount', total - paid,
    'balanceDue', total - paid,
    'paymentMode', coalesce(nullif(trim(p_payment_mode), ''), 'Cash'),
    'status', case when paid = total then 'Paid' else 'Partial' end,
    'stockSource', 'shared_readymade',
    'createdBy', p_performed_by,
    'createdAt', now()
  );
  insert into public.offline_orders(id, data, created_at) values (p_order_id, sale, now());
  return sale;
end;
$$;

revoke all on function public.master_offline_sell_readymades(uuid,text,text,text,jsonb,numeric,text,text,text) from public, anon, authenticated;
grant execute on function public.master_offline_sell_readymades(uuid,text,text,text,jsonb,numeric,text,text,text) to service_role;
notify pgrst, 'reload schema';