create table if not exists public.inventory_operations (
  id uuid primary key,
  request jsonb not null,
  result jsonb not null,
  performed_by text not null,
  created_at timestamptz not null default now()
);
alter table public.inventory_operations enable row level security;
revoke all on public.inventory_operations from anon, authenticated;
grant all on public.inventory_operations to service_role;

create or replace function public.inventory_current_operation_units(p_result jsonb)
returns jsonb language sql security definer set search_path=public as $$
  select coalesce(jsonb_agg(to_jsonb(unit) order by entry.ordinal),'[]'::jsonb)
  from jsonb_array_elements(p_result) with ordinality entry(value,ordinal)
  join public.inventory_units unit on unit.id::text=entry.value->>'id';
$$;
revoke all on function public.inventory_current_operation_units(jsonb) from public,anon,authenticated;

create or replace function public.inventory_adjust_balance(p_product_id text, p_location text, p_location_id text, p_size text, p_amount numeric, p_fabric boolean)
returns void language plpgsql security definer set search_path = public as $$
declare
  product public.fabrics%rowtype;
  branch public.fc_fabrics%rowtype;
  source_branch public.fc_fabrics%rowtype;
  stock_key text := coalesce(nullif(p_size,''),'quantity');
  next_quantity numeric;
  breakdown jsonb;
  external_record record;
  external_data jsonb;
  canonical_name text;
begin
  select * into product from public.fabrics where id::text=p_product_id for update;
  if p_location in ('online','fc','br') and product.id is not null and (not p_fabric or p_location='online') then
    next_quantity := case when p_fabric then coalesce(product."currentLength",0) else coalesce((product."stockBreakdown"->>stock_key)::numeric,0) end + p_amount;
    if next_quantity < 0 then raise exception 'Insufficient stock'; end if;
    if not p_fabric and p_amount < 0 and next_quantity < coalesce((select sum(quantity) from public.tailor_stock_commitments where product_id=p_product_id and size=stock_key),0) then
      raise exception 'Stock is reserved for online orders';
    end if;
    if p_fabric then update public.fabrics set "currentLength"=next_quantity where id::text=p_product_id;
    else update public.fabrics set "stockBreakdown"=jsonb_set(coalesce("stockBreakdown",'{}'),array[stock_key],to_jsonb(next_quantity::integer),true) where id::text=p_product_id;
    end if;
  elsif p_location in ('fc','br') then
    select * into branch from public.fc_fabrics where store_id=p_location and (id::text=p_product_id or data->>'sourceFabricId'=p_product_id) order by created_at limit 1 for update;
    if not found then
      if p_amount < 0 then raise exception 'Branch stock item not found'; end if;
      select * into source_branch from public.fc_fabrics where id::text=p_product_id or data->>'sourceFabricId'=p_product_id order by created_at limit 1;
      insert into public.fc_fabrics(id,store_id,data) values(gen_random_uuid(),p_location,
        coalesce(source_branch.data,'{}') || jsonb_build_object('name',coalesce(product.name,source_branch.data->>'name'),'sourceFabricId',p_product_id,'quantity',0,'stockMeters',0,'stockBreakdown','{}'::jsonb,'sizeBreakdown','{}'::jsonb)) returning * into branch;
    end if;
    if p_fabric then
      next_quantity := coalesce((branch.data->>'stockMeters')::numeric,0)+p_amount;
      if next_quantity < 0 then raise exception 'Insufficient branch metres'; end if;
      update public.fc_fabrics set data=data || jsonb_build_object('stockMeters',next_quantity) where id=branch.id;
    else
      breakdown := coalesce(branch.data->'stockBreakdown',branch.data->'sizeBreakdown','{}');
      if stock_key='quantity' and not breakdown ? stock_key then breakdown := breakdown || jsonb_build_object(stock_key,coalesce((branch.data->>'quantity')::numeric,0)); end if;
      next_quantity := coalesce((breakdown->>stock_key)::numeric,0)+p_amount;
      if next_quantity < 0 then raise exception 'Insufficient branch pieces'; end if;
      breakdown := jsonb_set(breakdown,array[stock_key],to_jsonb(next_quantity::integer),true);
      update public.fc_fabrics set data=data || jsonb_build_object('stockBreakdown',breakdown,'sizeBreakdown',breakdown,'quantity',(select sum(value::numeric) from jsonb_each_text(breakdown))) where id=branch.id;
    end if;
  elsif p_location='fba' then
    if product.id is null then select * into source_branch from public.fc_fabrics where id::text=p_product_id or data->>'sourceFabricId'=p_product_id order by created_at limit 1; end if;
    select id,data into external_record from public.fba_inventory where id::text=p_product_id or data->>'sourceFabricId'=p_product_id order by created_at limit 1 for update;
    if not found then
      if p_amount<0 then raise exception 'FBA stock item not found'; end if;
      insert into public.fba_inventory(id,data) values(gen_random_uuid(),jsonb_build_object('name',coalesce(product.name,source_branch.data->>'name'),'sku',coalesce(product.sku,source_branch.data->>'sku'),'sellingPrice',coalesce(product."sellingPrice",(source_branch.data->>'sellingPrice')::numeric),'costPrice',coalesce(product."productionCostPerPiece",(source_branch.data->>'costPrice')::numeric),'sourceFabricId',p_product_id,'itemType',case when p_fabric then 'Fabric' else coalesce(product.type,source_branch.data->>'itemType','Outfit') end,'quantity',0,'stockMeters',0,'stockBreakdown','{}'::jsonb)) returning id,data into external_record;
    end if;
    external_data := coalesce(external_record.data,'{}');
    if p_fabric then
      next_quantity := coalesce((external_data->>'stockMeters')::numeric,0)+p_amount;
      if next_quantity<0 then raise exception 'Insufficient FBA metres'; end if;
      update public.fba_inventory set data=external_data || jsonb_build_object('stockMeters',next_quantity) where id=external_record.id;
    else
      breakdown := coalesce(external_data->'stockBreakdown',external_data->'sizeBreakdown','{}');
      if stock_key='quantity' and not breakdown ? stock_key then breakdown := breakdown || jsonb_build_object(stock_key,coalesce((external_data->>'quantity')::numeric,0)); end if;
      next_quantity := coalesce((breakdown->>stock_key)::numeric,0)+p_amount;
      if next_quantity<0 then raise exception 'Insufficient FBA pieces'; end if;
      breakdown := jsonb_set(breakdown,array[stock_key],to_jsonb(next_quantity::integer),true);
      update public.fba_inventory set data=external_data || jsonb_build_object('stockBreakdown',breakdown,'sizeBreakdown',breakdown,'quantity',(select sum(value::numeric) from jsonb_each_text(breakdown))) where id=external_record.id;
    end if;
  elsif p_location='franchise' then
    if nullif(trim(p_location_id),'') is null then raise exception 'Franchise ID is required'; end if;
    if product.id is null then select * into source_branch from public.fc_fabrics where id::text=p_product_id or data->>'sourceFabricId'=p_product_id order by created_at limit 1; canonical_name:=source_branch.data->>'name';
    else canonical_name := product.name; end if;
    if canonical_name is null then raise exception 'Canonical product link required for franchise stock'; end if;
    canonical_name := canonical_name || case when p_size is not null and p_size<>'quantity' then ' — Size ' || p_size else '' end;
    select id,quantity,meters into external_record from public.franchise_stock where franchise_id::text=p_location_id and warehouse_item_id::text=p_product_id and item_name=canonical_name order by created_at limit 1 for update;
    if not found then
      if p_amount<0 then raise exception 'Franchise stock item not found'; end if;
      insert into public.franchise_stock(franchise_id,franchise_name,warehouse_item_id,warehouse_source,item_name,item_type,quantity,meters,selling_price,cost_price)
        values(p_location_id,p_location_id,p_product_id,case when product.id is null then source_branch.store_id else 'online' end,canonical_name,case when p_fabric then 'Fabric' else coalesce(product.type,source_branch.data->>'itemType','Outfit') end,0,0,coalesce(product."sellingPrice",(source_branch.data->>'sellingPrice')::numeric,0),coalesce(product."productionCostPerPiece",(source_branch.data->>'costPrice')::numeric,0)) returning id,quantity,meters into external_record;
    end if;
    next_quantity := case when p_fabric then coalesce(external_record.meters,0) else coalesce(external_record.quantity,0) end+p_amount;
    if next_quantity<0 then raise exception 'Insufficient franchise stock'; end if;
    if p_fabric then update public.franchise_stock set meters=next_quantity where id=external_record.id;
    else update public.franchise_stock set quantity=next_quantity where id=external_record.id; end if;
  else
    raise exception 'Unsupported inventory location';
  end if;
end;
$$;

create or replace function public.universal_inventory_operation(p_id uuid, p_action text, p_barcodes jsonb, p_actor text, p_role text,
  p_location text default null, p_location_id text default null, p_reason text default null, p_quantity numeric default null, p_reference text default null, p_franchise_id text default null, p_quantities jsonb default '{}')
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  saved public.inventory_operations%rowtype;
  unit public.inventory_units%rowtype;
  product public.fabrics%rowtype;
  current_unit public.inventory_units%rowtype;
  barcode_text text;
  request_data jsonb := jsonb_build_object('action',p_action,'barcodes',p_barcodes,'location',p_location,'locationId',p_location_id,'reason',p_reason,'quantity',p_quantity,'quantities',p_quantities,'reference',p_reference,'actor',p_actor,'role',p_role,'franchise',p_franchise_id);
  result jsonb := '[]';
  amount numeric;
  destination text;
  shared boolean;
  fabric boolean;
  transfer_event public.inventory_events%rowtype;
begin
  if p_role not in ('admin','owner','staff','fc','franchise') then raise exception 'Inventory access required'; end if;
  if p_action not in ('send','receive','return','inspect','deduct','rack_in','rack_out','correct_size') then raise exception 'Invalid inventory action'; end if;
  if jsonb_typeof(p_barcodes) is distinct from 'array' or jsonb_array_length(p_barcodes) not between 1 and 500 then raise exception 'Provide 1 to 500 barcodes'; end if;
  if (select count(distinct value) from jsonb_array_elements_text(p_barcodes)) <> jsonb_array_length(p_barcodes) then raise exception 'Duplicate barcode in operation'; end if;
  perform pg_advisory_xact_lock(hashtextextended('inventory-operation:' || p_id,0));
  select * into saved from public.inventory_operations where id=p_id;
  if found then
    if saved.request is distinct from request_data then raise exception 'Operation ID belongs to a different request'; end if;
    return public.inventory_current_operation_units(saved.result);
  end if;
  if p_action in ('send','deduct','return') and nullif(trim(p_reason),'') is null then raise exception 'A reason or receipt reference is required'; end if;
  if p_action='deduct' and p_role not in ('admin','owner') then raise exception 'Stock corrections require administrator approval'; end if;
  if p_action='correct_size' and (p_role not in ('admin','owner') or nullif(trim(p_reference),'') is null or length(p_reference)>30) then raise exception 'Administrator and valid corrected size required'; end if;
  if p_action='send' and (p_location is null or p_location not in ('online','fc','br','fba','franchise')) then raise exception 'Select a supported destination'; end if;
  if p_action='send' and p_location='franchise' and nullif(trim(p_location_id),'') is null then raise exception 'Franchise ID is required'; end if;
  for barcode_text in select distinct product_id from public.inventory_units where barcode in (select value from jsonb_array_elements_text(p_barcodes)) order by 1 loop
    perform pg_advisory_xact_lock(hashtextextended('barcode-product:' || barcode_text,0));
    perform 1 from public.fabrics where id::text=barcode_text for update;
  end loop;
  for barcode_text in select value from jsonb_array_elements_text(p_barcodes) order by value loop
    select * into unit from public.inventory_units where barcode=barcode_text for update;
    if not found or unit.product_id is null then raise exception 'Barcode is unregistered or has no product link: %',barcode_text; end if;
    if p_role='fc' and unit.location_type not in ('fc','br') then raise exception 'This unit is outside Master Offline'; end if;
    if p_role='franchise' and (unit.location_type <> 'franchise' or unit.location_id is distinct from p_franchise_id) then raise exception 'This unit is outside your franchise'; end if;
    select * into product from public.fabrics where id::text=unit.product_id;
    fabric := unit.unit_type in ('fabric_roll','fabric_cut');
    shared := product.id is not null and not fabric and lower(coalesce(product.type,'')) <> 'fabric';
    destination := coalesce(p_location,unit.location_type);
    if p_action='send' then
      if unit.status not in ('available','back_room','on_rack') then raise exception 'Unit cannot be transferred in its current status'; end if;
      if destination=unit.location_type and p_location_id is not distinct from unit.location_id then raise exception 'Source and destination must differ'; end if;
      if unit.location_type not in ('online','fc','br','fba','franchise') then raise exception 'Unsupported source location'; end if;
      if fabric then
        amount := coalesce((p_quantities->>barcode_text)::numeric,p_quantity,unit.current_quantity);
        if amount<=0 or amount>unit.current_quantity then raise exception 'Invalid fabric transfer metres'; end if;
        if amount<unit.current_quantity then
          perform public.record_inventory_event(unit.barcode,'quantity_adjustment',null,null,null,-amount,'inventory_operation',p_id::text,p_actor,'Cut for stock transfer',jsonb_build_object('aggregateSynced',true,'cutMetres',amount));
          unit := public.create_inventory_unit('POSH-U-' || upper(replace(gen_random_uuid()::text,'-','')),'fabric_cut',unit.item_name,unit.product_id,unit.sku,null,unit.color,amount,unit.unit_of_measure,
            unit.location_type,unit.location_id,unit.location_name,p_actor,jsonb_build_object('source','transfer-cut','parentUnitId',unit.id,'labelAttached',false));
        end if;
      end if;
      if shared and unit.location_type in ('online','fc','br') and destination in ('online','fc','br') then
        if coalesce((product."stockBreakdown"->>coalesce(unit.size,'quantity'))::numeric,0) < coalesce((select sum(quantity) from public.tailor_stock_commitments where product_id=unit.product_id and size=coalesce(unit.size,'quantity')),0)+1 then raise exception 'Stock is reserved for online orders'; end if;
      else
        perform public.inventory_adjust_balance(unit.product_id,unit.location_type,unit.location_id,unit.size,-unit.current_quantity,fabric);
      end if;
      current_unit := public.record_inventory_event(unit.barcode,'transfer_out',destination,p_location_id,case when destination='franchise' then 'Franchise ' || p_location_id else destination end,0,'inventory_operation',p_id::text,p_actor,p_reason,jsonb_build_object('aggregateSynced',true,'sharedReadymade',shared));
    elsif p_action='receive' then
      if unit.status <> 'in_transit' then raise exception 'Only incoming stock can be received'; end if;
      if p_location is not null and (unit.location_type<>p_location or (p_location='franchise' and unit.location_id is distinct from p_location_id)) then raise exception 'Incoming barcode is addressed to another location'; end if;
      select * into transfer_event from public.inventory_events where inventory_unit_id=unit.id and event_type='transfer_out' order by occurred_at desc,id desc limit 1;
      if not found or transfer_event.reference_type <> 'inventory_operation' then raise exception 'Incoming transfer requires reconciliation before receipt'; end if;
      if not (shared and transfer_event.from_location_type in ('online','fc','br') and unit.location_type in ('online','fc','br')) then
        perform public.inventory_adjust_balance(unit.product_id,unit.location_type,unit.location_id,unit.size,unit.current_quantity,fabric);
      end if;
      current_unit := public.record_inventory_event(barcode_text,'transfer_in',unit.location_type,unit.location_id,unit.location_name,0,'inventory_operation',p_id::text,p_actor,p_reason,jsonb_build_object('aggregateSynced',true,'transferId',transfer_event.reference_id));
    elsif p_action='return' then
      if unit.status <> 'sold' or nullif(trim(p_reference),'') is null then raise exception 'A sold piece and original bill reference are required'; end if;
      if not exists(select 1 from public.inventory_events where inventory_unit_id=unit.id and event_type='sold' and reference_id=p_reference) then raise exception 'Barcode does not belong to this bill'; end if;
      if fabric then raise exception 'Fabric returns require measured reconciliation'; end if;
      current_unit := public.record_inventory_event(barcode_text,'return_received',unit.location_type,unit.location_id,unit.location_name,1,'inventory_operation',p_id::text,p_actor,p_reason,jsonb_build_object('originalBill',p_reference,'aggregateSynced',true));
      update public.inventory_units set metadata=metadata || '{"stockExcludedUntilInspection":true}'::jsonb where id=unit.id;
    elsif p_action='inspect' then
      if unit.status <> 'inspection' then raise exception 'Only returned inspection stock can be approved'; end if;
      if coalesce((unit.metadata->>'stockExcludedUntilInspection')::boolean,false) is not true then raise exception 'Historical inspection stock requires reconciliation'; end if;
      perform public.inventory_adjust_balance(unit.product_id,unit.location_type,unit.location_id,unit.size,unit.current_quantity,fabric);
      current_unit := public.record_inventory_event(barcode_text,'inspection_passed',null,null,null,0,'inventory_operation',p_id::text,p_actor,p_reason,'{}');
      update public.inventory_units set metadata=metadata || '{"stockExcludedUntilInspection":false}'::jsonb where id=unit.id;
    elsif p_action='deduct' then
      if unit.status not in ('available','back_room','on_rack') then raise exception 'Only available stock can be deducted'; end if;
      amount := coalesce(p_quantity,unit.current_quantity);
      if amount <= 0 or amount > unit.current_quantity or (not fabric and amount <> 1) then raise exception 'Invalid deduction quantity'; end if;
      perform public.inventory_adjust_balance(unit.product_id,unit.location_type,unit.location_id,unit.size,-amount,fabric);
      current_unit := public.record_inventory_event(barcode_text,case when amount=unit.current_quantity then 'lost' else 'quantity_adjustment' end,null,null,null,-amount,'inventory_operation',p_id::text,p_actor,p_reason,'{}');
    elsif p_action='correct_size' then
      if fabric or unit.status not in ('available','back_room') or unit.current_quantity<>1 then raise exception 'Only an available piece can change size'; end if;
      if coalesce(unit.size,'quantity')=p_reference then raise exception 'Size already matches'; end if;
      perform public.inventory_adjust_balance(unit.product_id,unit.location_type,unit.location_id,unit.size,-1,false);
      perform public.inventory_adjust_balance(unit.product_id,unit.location_type,unit.location_id,p_reference,1,false);
      perform public.record_inventory_event(barcode_text,'quantity_adjustment',null,null,null,0,'inventory_operation',p_id::text,p_actor,p_reason,jsonb_build_object('oldSize',unit.size,'newSize',p_reference));
      update public.inventory_units set size=p_reference where id=unit.id returning * into current_unit;
    else
      if unit.status not in ('available','back_room','on_rack') then raise exception 'Only available stock can change rack status'; end if;
      if (p_action='rack_in' and unit.status='on_rack') or (p_action='rack_out' and unit.status<>'on_rack') then raise exception 'Rack status already matches'; end if;
      current_unit := public.record_inventory_event(barcode_text,p_action,null,null,null,0,'inventory_operation',p_id::text,p_actor,p_reason,'{}');
    end if;
    update public.inventory_units set location_id=case when location_type='franchise' then location_id else null end where id=unit.id returning * into current_unit;
    result := result || jsonb_build_array(to_jsonb(current_unit));
  end loop;
  insert into public.inventory_operations(id,request,result,performed_by) values(p_id,request_data,result,p_actor);
  return result;
end;
$$;

revoke all on function public.inventory_adjust_balance(text,text,text,text,numeric,boolean) from public,anon,authenticated;
revoke all on function public.universal_inventory_operation(uuid,text,jsonb,text,text,text,text,text,numeric,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.universal_inventory_operation(uuid,text,jsonb,text,text,text,text,text,numeric,text,text,jsonb) to service_role;

create or replace function public.universal_stock_receipt(p_id uuid,p_product_id text,p_location text,p_size text,p_quantity numeric,p_reference text,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  saved public.inventory_operations%rowtype;
  product public.fabrics%rowtype;
  branch public.fc_fabrics%rowtype;
  request_data jsonb := jsonb_build_object('action','add','productId',p_product_id,'location',p_location,'size',p_size,'quantity',p_quantity,'reference',p_reference,'actor',p_actor,'role',p_role);
  fabric boolean;
  labels jsonb := '[]';
  result jsonb;
  ordinal integer;
  item_name text;
begin
  if p_role not in ('admin','owner','fc') or (p_role='fc' and p_location not in ('fc','br')) then raise exception 'Stock receipt access required'; end if;
  if p_location not in ('online','fc','br','fba') or p_location is null or p_quantity <= 0 or p_quantity is null then raise exception 'Valid location and positive receipt quantity required'; end if;
  if nullif(trim(p_reference),'') is null then raise exception 'Supplier receipt or production reference is required'; end if;
  perform pg_advisory_xact_lock(hashtextextended('inventory-operation:' || p_id,0));
  select * into saved from public.inventory_operations where id=p_id;
  if found then
    if saved.request is distinct from request_data then raise exception 'Operation ID belongs to a different request'; end if;
    return public.inventory_current_operation_units(saved.result);
  end if;
  perform pg_advisory_xact_lock(hashtextextended('barcode-product:' || p_product_id,0));
  select * into product from public.fabrics where id::text=p_product_id for update;
  if not found then
    select * into branch from public.fc_fabrics where id::text=p_product_id and store_id=p_location for update;
    if not found then raise exception 'Create the catalogue item before receiving stock'; end if;
  end if;
  item_name := coalesce(product.name,branch.data->>'name');
  fabric := lower(coalesce(product.type,branch.data->>'itemType',''))='fabric';
  if not fabric and (p_quantity <> trunc(p_quantity) or p_quantity > 500) then raise exception 'Receive 1 to 500 whole pieces'; end if;
  perform public.inventory_adjust_balance(p_product_id,p_location,null,p_size,p_quantity,fabric);
  for ordinal in 1..case when fabric then 1 else p_quantity::integer end loop
    labels := labels || jsonb_build_array(jsonb_build_object('barcode','POSH-U-' || upper(replace(gen_random_uuid()::text,'-','')),
      'productId',p_product_id,'itemName',item_name,'unitType',case when fabric then 'fabric_roll' when product.id is null then 'accessory' else 'outfit' end,
      'size',case when fabric then null else p_size end,'originalQuantity',case when fabric then p_quantity else 1 end,
      'unitOfMeasure',case when fabric then 'm' else 'piece' end,'locationType',p_location,'locationName',p_location));
  end loop;
  result := public.register_inventory_labels(labels,p_actor);
  insert into public.inventory_operations(id,request,result,performed_by) values(p_id,request_data,result,p_actor);
  return result;
end;
$$;
revoke all on function public.universal_stock_receipt(uuid,text,text,text,numeric,text,text,text) from public,anon,authenticated;
grant execute on function public.universal_stock_receipt(uuid,text,text,text,numeric,text,text,text) to service_role;

create or replace function public.universal_stock_batch_receipt(p_id uuid,p_product_id text,p_location text,p_variants jsonb,p_reference text,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  saved public.inventory_operations%rowtype;
  request_data jsonb := jsonb_build_object('action','addVariants','productId',p_product_id,'location',p_location,'variants',p_variants,'reference',p_reference,'actor',p_actor,'role',p_role);
  variant record;
  result jsonb := '[]';
begin
  if jsonb_typeof(p_variants) is distinct from 'object' or (select count(*) from jsonb_each(p_variants))=0 then raise exception 'Provide receipt sizes and quantities'; end if;
  if (select coalesce(sum(value::numeric),0) from jsonb_each_text(p_variants))>500 then raise exception 'Receive at most 500 pieces in one batch'; end if;
  perform pg_advisory_xact_lock(hashtextextended('inventory-operation:' || p_id,0));
  select * into saved from public.inventory_operations where id=p_id;
  if found then
    if saved.request is distinct from request_data then raise exception 'Operation ID belongs to a different request'; end if;
    return public.inventory_current_operation_units(saved.result);
  end if;
  for variant in select key,value from jsonb_each_text(p_variants) order by key loop
    result := result || public.universal_stock_receipt(gen_random_uuid(),p_product_id,p_location,variant.key,variant.value::numeric,p_reference,p_actor,p_role);
  end loop;
  insert into public.inventory_operations(id,request,result,performed_by) values(p_id,request_data,result,p_actor);
  return result;
end;
$$;
revoke all on function public.universal_stock_batch_receipt(uuid,text,text,jsonb,text,text,text) from public,anon,authenticated;
grant execute on function public.universal_stock_batch_receipt(uuid,text,text,jsonb,text,text,text) to service_role;