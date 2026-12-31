-- Detailed stock-reconciliation errors (2026-12-31): name the offending
-- product/size/store and exact physical vs saved counts so staff never guess.
-- Apply only with Adwait approval; no stock/order data is changed by this file.
begin;
set local lock_timeout = '5s';
create or replace function public.unified_checkout_labels(p_line jsonb,p_store text,p_actor text)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  product public.fabrics%rowtype;
  branch public.fc_fabrics%rowtype;
  unit public.inventory_units%rowtype;
  product_id text;
  alias_id text;
  shared boolean := p_line->>'stockId' like 'online_outfit:%';
  stock_size text := nullif(trim(p_line->>'size'),'');
  kind text;
  item_name text;
  photo text;
  category text;
  selling_price numeric;
  capacity numeric;
  tracked numeric;
  missing numeric;
  amount numeric := (p_line->>'qty')::numeric;
  remaining numeric := amount;
  labels jsonb := '[]';
  allocations jsonb := '[]';
  entry text;
  explicit_labels boolean := p_line ? 'barcodes' and jsonb_array_length(p_line->'barcodes')>0;
begin
  product_id := substring(p_line->>'stockId' from case when shared then 15 else 8 end);
  if shared then
    perform pg_advisory_xact_lock(hashtextextended('barcode-product:'||product_id,0));
    select * into product from public.fabrics where id::text=product_id for update;
    if not found or lower(coalesce(product.type,''))='fabric' then raise exception 'Shared readymade not found'; end if;
    stock_size := coalesce(stock_size,'quantity');
    kind := 'outfit';
    category := product.type;
    item_name := product.name;
    photo := product."imageUrl";
    selling_price := product."sellingPrice";
    capacity := coalesce((product."stockBreakdown"->>stock_size)::numeric,0);
  else
    select * into branch from public.fc_fabrics where id::text=product_id and store_id=p_store for update;
    if not found then raise exception 'Stock item does not belong to selected store'; end if;
    alias_id := nullif(branch.data->>'sourceFabricId','');
    -- Lock both historical and canonical identities in a stable order.
    for entry in select distinct id from unnest(array[product_id,alias_id]) id where id is not null order by id loop
      perform pg_advisory_xact_lock(hashtextextended('barcode-product:'||entry,0));
    end loop;
    if alias_id is not null and alias_id<>product_id and (
      exists(select 1 from public.fc_fabrics where store_id=p_store and id<>branch.id
        and (id::text=alias_id or data->>'sourceFabricId'=alias_id))
      or exists(select 1 from public.fabrics where id::text=alias_id and lower(coalesce(type,''))<>'fabric')
    ) then raise exception 'Ambiguous historical stock identity for % at %; reconcile before checkout', coalesce(branch.data->>'name',product_id), upper(p_store); end if;
    category := lower(coalesce(branch.data->>'itemType','other'));
    kind := case when category='fabric' then 'fabric_roll' when category='accessory' then 'accessory' else 'other' end;
    item_name := branch.data->>'name';
    photo := coalesce(branch.data->>'imageUrl',branch.data->>'photoUrl');
    selling_price := nullif(branch.data->>'sellingPrice','')::numeric;
    if kind='fabric_roll' then
      stock_size := null;
      capacity := coalesce((branch.data->>'stockMeters')::numeric,0);
    elsif coalesce(branch.data->'stockBreakdown',branch.data->'sizeBreakdown','{}')<>'{}'::jsonb then
      stock_size := coalesce(stock_size,'quantity');
      capacity := coalesce((coalesce(branch.data->'stockBreakdown',branch.data->'sizeBreakdown')->>stock_size)::numeric,0);
    else
      if stock_size is not null and stock_size<>'quantity' then raise exception 'This stock item does not have size-specific quantities'; end if;
      stock_size := null;
      capacity := coalesce((branch.data->>'quantity')::numeric,0);
    end if;
  end if;
  if nullif(trim(item_name),'') is null then raise exception 'Stock item name is missing'; end if;
  if selling_price is null or selling_price<=0 or selling_price::text in ('NaN','Infinity','-Infinity') then
    raise exception 'Stock item has no selling price. Set it in Stock before selling.';
  end if;
  if amount<=0 or amount>10000 or amount::text in ('NaN','Infinity','-Infinity')
    or (kind='fabric_roll' and amount<>round(amount,3))
    or (kind<>'fabric_roll' and amount<>trunc(amount)) or amount>capacity then
    raise exception 'Invalid or unavailable stock quantity for % (%) at %: requested %, saved stock %', item_name, coalesce(stock_size,'whole piece'), upper(p_store), amount, capacity;
  end if;
  -- Count held, inspection, damaged and transit identities too, including other shared locations.
  -- They are not available for sale and cannot be re-created as unlabelled inventory.
  perform 1 from public.inventory_units u
    where u.product_id in (product_id,alias_id)
    order by u.barcode for update;
  select coalesce(sum(current_quantity),0) into tracked from public.inventory_units u
    where u.product_id in (product_id,alias_id)
      and (case when shared then u.location_type in ('online','fc','br') else u.location_type=p_store end)
      and (case when kind='fabric_roll' then u.unit_type in ('fabric_roll','fabric_cut')
        else u.unit_type in ('outfit','accessory','other') and coalesce(u.size,'quantity')=coalesce(stock_size,'quantity') end)
      and u.status not in ('sold','lost','finished') and u.current_quantity>0;
  if tracked>capacity then raise exception 'Physical identities exceed saved stock for % (%) at %: physical identities %, saved stock %, excess %; reconcile before checkout', item_name, coalesce(stock_size,'whole piece'), upper(p_store), tracked, capacity, tracked-capacity; end if;
  if explicit_labels then
    if exists(select value from jsonb_array_elements_text(p_line->'barcodes') group by value having count(*)>1) then
      raise exception 'Duplicate supplied barcode';
    end if;
    for entry in select jsonb_array_elements_text(p_line->'barcodes') loop
      select * into unit from public.inventory_units u where u.barcode=entry for update;
      if not found or unit.location_type<>p_store or unit.location_id is not null or unit.archived_at is not null
        or unit.product_id is null or unit.product_id not in (product_id,coalesce(alias_id,product_id))
        or unit.status not in ('available','back_room','on_rack')
        or (kind='fabric_roll' and (unit.unit_type not in ('fabric_roll','fabric_cut') or unit.current_quantity<=0))
        or (kind<>'fabric_roll' and (unit.current_quantity<>1 or unit.unit_type not in ('outfit','accessory','other')
          or coalesce(unit.size,'quantity')<>coalesce(stock_size,'quantity'))) then
        raise exception 'Selected barcode % is not available for % (%) at %', entry, item_name, coalesce(stock_size,'whole piece'), upper(p_store);
      end if;
      if remaining<=0 then raise exception 'Too many material labels'; end if;
      labels := labels || jsonb_build_array(entry);
      allocations := allocations || jsonb_build_array(jsonb_build_object('barcode',entry,
        'qty',case when kind='fabric_roll' then least(remaining,unit.current_quantity) else 1 end));
      remaining := remaining-case when kind='fabric_roll' then least(remaining,unit.current_quantity) else 1 end;
    end loop;
  end if;
  if remaining>0 then
    for unit in select * from public.inventory_units u
      where u.product_id in (product_id,alias_id) and u.location_type=p_store and u.location_id is null
        and not (labels ? u.barcode)
        and not (coalesce(p_line->'_excludedBarcodes','[]') ? u.barcode)
        and u.status in ('available','back_room','on_rack') and u.archived_at is null
        and (case when kind='fabric_roll' then u.unit_type in ('fabric_roll','fabric_cut') and u.current_quantity>0
          else u.unit_type in ('outfit','accessory','other') and u.current_quantity=1
            and coalesce(u.size,'quantity')=coalesce(stock_size,'quantity') end)
      order by u.created_at,u.barcode for update
    loop
      exit when remaining<=0;
      labels := labels || jsonb_build_array(unit.barcode);
      allocations := allocations || jsonb_build_array(jsonb_build_object('barcode',unit.barcode,
        'qty',case when kind='fabric_roll' then least(remaining,unit.current_quantity) else 1 end));
      remaining := remaining-case when kind='fabric_roll' then least(remaining,unit.current_quantity) else 1 end;
    end loop;
    if remaining>0 then
      missing := capacity-tracked;
      if remaining>missing then raise exception 'Not enough eligible stock for % (%) at %: requested %, eligible unlabelled stock %, physical identities %, saved stock %; held/transit stock cannot be sold', item_name, coalesce(stock_size,'whole piece'), upper(p_store), amount, missing, tracked, capacity; end if;
      while remaining>0 loop
        unit := public.create_inventory_unit(
          p_barcode=>'UC-'||gen_random_uuid()::text,p_unit_type=>kind,p_item_name=>item_name,
          p_product_id=>product_id,p_size=>stock_size,
          p_original_quantity=>case when kind='fabric_roll' then remaining else 1 end,
          p_unit_of_measure=>case when kind='fabric_roll' then 'meter' else 'piece' end,
          p_location_type=>p_store,p_performed_by=>p_actor,
          p_metadata=>jsonb_build_object('source','unified-checkout-reconciliation','aggregateSynced',true,
            'labelAttached',false,'reconciledCapacity',capacity,'previouslyTracked',tracked));
        labels := labels || jsonb_build_array(unit.barcode);
        allocations := allocations || jsonb_build_array(jsonb_build_object('barcode',unit.barcode,
          'qty',case when kind='fabric_roll' then remaining else 1 end));
        remaining := remaining-case when kind='fabric_roll' then remaining else 1 end;
      end loop;
    end if;
  end if;
  if jsonb_array_length(labels)=0 or (kind<>'fabric_roll' and jsonb_array_length(labels)<>amount) then raise exception 'Barcode quantities do not match material line'; end if;
  remaining := amount;
  for entry in select jsonb_array_elements_text(labels) loop
    select * into unit from public.inventory_units u where u.barcode=entry for update;
    if not found or unit.location_type<>p_store or unit.location_id is not null or unit.archived_at is not null
      or unit.product_id is null or unit.product_id not in (product_id,coalesce(alias_id,product_id))
      or unit.status not in ('available','back_room','on_rack')
      or (kind='fabric_roll' and (unit.unit_type not in ('fabric_roll','fabric_cut') or unit.current_quantity<=0))
      or (kind<>'fabric_roll' and (unit.current_quantity<>1 or unit.unit_type not in ('outfit','accessory','other')
        or coalesce(unit.size,'quantity')<>coalesce(stock_size,'quantity'))) then
      raise exception 'Selected barcode % is not available for % (%) at %', entry, item_name, coalesce(stock_size,'whole piece'), upper(p_store);
    end if;
    if kind<>'fabric_roll' and unit.size is distinct from stock_size
      and coalesce(unit.size,'quantity')='quantity' and coalesce(stock_size,'quantity')='quantity' then
      perform public.record_inventory_event(p_barcode=>entry,p_event_type=>'label_reprinted',
        p_reference_type=>'unified_identity_reconciliation',p_performed_by=>p_actor,
        p_reason=>'Normalize the historical no-size identity; quantity and stock are unchanged',
        p_metadata=>jsonb_build_object('aggregateSynced',true,'previousSize',unit.size,'size',stock_size));
      update public.inventory_units u set size=stock_size where u.id=unit.id;
    end if;
    remaining := remaining-case when kind='fabric_roll' then least(remaining,unit.current_quantity) else 1 end;
  end loop;
  if remaining>0 then raise exception 'Barcode quantities do not match material line'; end if;
  return (p_line-'jobs') || jsonb_build_object('size',stock_size,'unitType',kind,'barcodes',labels,
    'allocations',allocations,'itemName',item_name,'price',selling_price,'category',category,'imageUrl',photo,'fabricPhotoUrl',photo);
end;
$$;
revoke all on function public.unified_checkout_labels(jsonb,text,text) from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
commit;
