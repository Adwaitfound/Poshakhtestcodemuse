create or replace function public.register_inventory_labels(p_labels jsonb, p_actor text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  label jsonb;
  product public.fabrics%rowtype;
  branch public.fc_fabrics%rowtype;
  existing public.inventory_units%rowtype;
  created public.inventory_units%rowtype;
  label_product_id text;
  label_location text;
  label_location_id text;
  stock_size text;
  label_type text;
  shared boolean;
  capacity numeric;
  tracked numeric;
  amount numeric;
  result jsonb := '[]'::jsonb;
  external_data jsonb;
begin
  if jsonb_typeof(p_labels) is distinct from 'array' or jsonb_array_length(p_labels) not between 1 and 500 then
    raise exception 'Provide 1 to 500 labels';
  end if;
  for label_product_id in select distinct value->>'productId' from jsonb_array_elements(p_labels) order by 1 loop
    if nullif(trim(label_product_id), '') is null then raise exception 'A canonical product ID is required'; end if;
    perform pg_advisory_xact_lock(hashtextextended('barcode-product:' || label_product_id, 0));
  end loop;
  for label in select value from jsonb_array_elements(p_labels) loop
    label_product_id := label->>'productId';
    label_location := label->>'locationType';
    label_location_id := nullif(label->>'locationId', '');
    stock_size := nullif(label->>'size', '');
    label_type := coalesce(label->>'unitType', 'outfit');
    amount := coalesce((label->>'originalQuantity')::numeric, 1);
    if nullif(trim(label->>'barcode'), '') is null or nullif(trim(label->>'itemName'), '') is null then raise exception 'Barcode and item name are required'; end if;
    if label_location not in ('online','fc','br','franchise','fba') or label_location is null then raise exception 'Invalid location'; end if;
    if label_location = 'franchise' and label_location_id is null then raise exception 'Franchise ID is required'; end if;
    if label_type not in ('outfit','accessory','other','fabric_roll','fabric_cut') or amount <= 0 then raise exception 'Invalid physical unit'; end if;
    if label_type not in ('fabric_roll','fabric_cut') and amount <> 1 then raise exception 'One barcode represents one piece'; end if;
    select * into existing from public.inventory_units where barcode = label->>'barcode' for update;
    if found then
      if existing.product_id is distinct from label_product_id or coalesce(existing.size,'quantity') is distinct from coalesce(stock_size,'quantity') or existing.unit_type is distinct from label_type then
        raise exception 'Barcode already belongs to a different physical unit';
      end if;
      result := result || jsonb_build_array(to_jsonb(existing));
      continue;
    end if;
    select * into product from public.fabrics where id::text = label_product_id for update;
    shared := found and lower(coalesce(product.type, '')) <> 'fabric' and label_type not in ('fabric_roll','fabric_cut') and label_location in ('online','fc','br');
    if shared then
      stock_size := coalesce(stock_size, 'quantity');
      capacity := coalesce((product."stockBreakdown"->>stock_size)::numeric, 0);
      select count(*) into tracked from public.inventory_units where product_id = label_product_id
        and coalesce(size,'quantity') = stock_size and location_type in ('online','fc','br')
        and status not in ('sold','dispatched','lost','finished');
      if label_location not in ('online','fc','br') then raise exception 'Register shared stock at online, FC or BR before transferring it'; end if;
    elsif label_location in ('fc','br') then
      select * into branch from public.fc_fabrics where id::text = label_product_id and store_id = label_location for update;
      if not found then raise exception 'Branch stock item not found'; end if;
      capacity := case when label_type in ('fabric_roll','fabric_cut') then coalesce((branch.data->>'stockMeters')::numeric,0)
        when stock_size is not null then coalesce((coalesce(branch.data->'stockBreakdown', branch.data->'sizeBreakdown')->>stock_size)::numeric,0)
        else coalesce((branch.data->>'quantity')::numeric,0) end;
      select coalesce(sum(case when label_type in ('fabric_roll','fabric_cut') then current_quantity else 1 end),0) into tracked
        from public.inventory_units where product_id = label_product_id and location_type = label_location
        and location_id is not distinct from label_location_id and size is not distinct from stock_size
        and status not in ('sold','dispatched','lost','finished');
    elsif label_location = 'online' and product.id is not null then
      capacity := coalesce(product."currentLength",0);
      select coalesce(sum(current_quantity),0) into tracked from public.inventory_units where product_id = label_product_id
        and location_type = 'online' and unit_type in ('fabric_roll','fabric_cut')
        and status not in ('sold','dispatched','lost','finished');
    elsif label_location='fba' then
      select data into external_data from public.fba_inventory where id::text=label_product_id or data->>'sourceFabricId'=label_product_id order by created_at limit 1 for update;
      if not found then raise exception 'FBA stock item not found'; end if;
      capacity := case when label_type in ('fabric_roll','fabric_cut') then coalesce((external_data->>'stockMeters')::numeric,0)
        when stock_size is null then coalesce((external_data->>'quantity')::numeric,0)
        else coalesce((coalesce(external_data->'stockBreakdown',external_data->'sizeBreakdown')->>stock_size)::numeric,0) end;
      select coalesce(sum(case when label_type in ('fabric_roll','fabric_cut') then current_quantity else 1 end),0) into tracked from public.inventory_units where product_id=label_product_id and location_type='fba' and size is not distinct from stock_size and status not in ('sold','dispatched','lost','finished');
    else
      raise exception 'Receive or transfer stock before creating labels at this location';
    end if;
    if tracked + amount > capacity then raise exception 'Stock is already fully labeled or label quantity exceeds verified stock. Reprint existing labels.'; end if;
    created := public.create_inventory_unit(
      label->>'barcode', label_type, label->>'itemName', label_product_id, label->>'sku', stock_size,
      label->>'color', amount, coalesce(label->>'unitOfMeasure','piece'), label_location, label_location_id,
      label->>'locationName', p_actor, jsonb_build_object('source','universal-labels','sharedReadymade',shared,'labelAttached',false));
    result := result || jsonb_build_array(to_jsonb(created));
  end loop;
  return result;
end;
$$;

revoke all on function public.register_inventory_labels(jsonb,text) from public,anon,authenticated;
grant execute on function public.register_inventory_labels(jsonb,text) to service_role;