begin;
set local lock_timeout = '5s';

create function public.unified_order_snapshot(p_bill jsonb) returns jsonb
language sql immutable set search_path=public as $$
  select p_bill || jsonb_build_object('checkoutRevision',coalesce((p_bill->>'checkoutRevision')::integer,0)+1,'fulfillment',
    (select coalesce(jsonb_agg(jsonb_build_object('lineId',value->>'id','status',value->>'status')),'[]')
      from (select value from jsonb_array_elements(p_bill->'items')
        union all select value from jsonb_array_elements(p_bill->'garments')) lines));
$$;

create function public.guard_unified_order_changes() returns trigger
language plpgsql set search_path=public as $$
begin
  if new.data->'unifiedCheckout'='true'::jsonb
    and current_setting('poshakh.unified_order',true) is distinct from new.id then
    raise exception 'Unified orders must be created and updated through unified checkout';
  end if;
  if tg_op='UPDATE' and old.data->'unifiedCheckout'='true'::jsonb
    and current_setting('poshakh.unified_order',true) is distinct from old.id then
    raise exception 'Use unified checkout to update this order; legacy editing and repricing are disabled';
  end if;
  return new;
end;
$$;
create trigger unified_order_changes_guard before insert or update of data on public.offline_orders
for each row execute function public.guard_unified_order_changes();

-- Keep list photos lightweight while preserving the explicit unified flag and revision.
create or replace function public.offline_order_cache_list_data()
returns trigger language plpgsql set search_path=public as $$
begin
  new.list_data := coalesce(new.data,'{}') - array['trialImages','qcImages','paymentProofs'];
  if new.data->'unifiedCheckout'='true'::jsonb then
    new.list_data := new.list_data || jsonb_build_object('garments',
      (select coalesce(jsonb_agg(value-array['designPhotos','measurementPhotos','fabricPhotoUrl']),'[]')
        from jsonb_array_elements(new.data->'garments')),
      'items',(select coalesce(jsonb_agg(value-array['imageUrl','fabricPhotoUrl']),'[]')
        from jsonb_array_elements(new.data->'items')));
  end if;
  return new;
end;
$$;

-- This adapter identifies previously unlabelled aggregate stock; it never receives new stock.
create function public.unified_checkout_labels(p_line jsonb,p_store text,p_actor text)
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
    ) then raise exception 'Ambiguous historical stock identity; reconcile before checkout'; end if;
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
    raise exception 'Invalid or unavailable stock quantity';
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
  if tracked>capacity then raise exception 'Physical identities exceed saved stock; reconcile before checkout'; end if;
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
        raise exception 'Selected barcode is not available for this store/product/size';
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
      if remaining>missing then raise exception 'Not enough eligible stock in this store; held/transit stock cannot be sold'; end if;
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
      raise exception 'Selected barcode is not available for this store/product/size';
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

create function public.unified_checkout_job(p_job jsonb,p_material jsonb)
returns jsonb language plpgsql set search_path=public as $$
declare field text; amount numeric; entry jsonb;
begin
  if jsonb_typeof(p_job) is distinct from 'object'
    or coalesce(p_job->>'id','') !~* '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
    or nullif(trim(p_job->>'type'),'') is null
    or p_job->>'measurementUnit' is null or p_job->>'measurementUnit' not in ('in','cm')
    or jsonb_typeof(p_job->'measurementsConfirmed') is distinct from 'boolean'
    or jsonb_typeof(p_job->'measurements') is distinct from 'object'
    or (p_job->'measurementsConfirmed'='true'::jsonb and p_job->'measurements'='{}'::jsonb)
    or exists(select 1 from jsonb_each(p_job->'measurements') where jsonb_typeof(value)<>'string')
    or (p_job->'measurementsConfirmed'='true'::jsonb and not exists(
      select 1 from jsonb_each_text(p_job->'measurements') where nullif(trim(value),'') is not null))
    or coalesce(p_job->>'dueDate','') !~ '^\d{4}-\d{2}-\d{2}$'
    or to_char((p_job->>'dueDate')::date,'YYYY-MM-DD')<>p_job->>'dueDate'
    or jsonb_typeof(p_job->'instructions') is distinct from 'string' then
    raise exception 'Job requires identity, type, due date and confirmed manual measurements';
  end if;
  foreach field in array array['serviceCharge','addonCharges','quantity'] loop
    if jsonb_typeof(p_job->field) is distinct from 'number' then raise exception 'Invalid job charge/quantity'; end if;
    amount := (p_job->>field)::numeric;
    if amount<0 or amount>10000000 or amount::text in ('NaN','Infinity','-Infinity')
      or (field='quantity' and (amount<1 or amount<>trunc(amount) or amount>10000))
      or (field<>'quantity' and amount<>round(amount,2)) then raise exception 'Invalid job charge/quantity'; end if;
  end loop;
  foreach field in array array['addons','designPhotos','measurementPhotos'] loop
    if jsonb_typeof(p_job->field) is distinct from 'array' or jsonb_array_length(p_job->field)>(case when field='addons' then 30 else 4 end) then raise exception 'Invalid job photos/addons'; end if;
    for entry in select value from jsonb_array_elements(p_job->field) loop
      if jsonb_typeof(entry)<>'string' or nullif(trim(entry#>>'{}'),'') is null
        or (field<>'addons' and length(entry#>>'{}')>2000000) then raise exception 'Invalid job photo/addon'; end if;
    end loop;
  end loop;
  return p_job || jsonb_build_object('fabricId',null,'fabricMeters',0,'fabricRevenue',0,
    'materialLineId',p_material->>'id','fabricName',coalesce(p_material->>'itemName','Customer material'),
    'fabricPhotoUrl',p_material->>'fabricPhotoUrl','fabricSource',case when p_material is null then 'Customer' else 'Stock' end,
    'status','Pending');
end;
$$;

create function public.unified_offline_checkout(p_request jsonb,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  request_id uuid := (p_request->>'requestId')::uuid;
  order_id uuid := (p_request->>'orderId')::uuid;
  store text := p_request->>'storeId';
  saved public.offline_order_changes%rowtype;
  request_data jsonb := jsonb_build_object('checkout',p_request,'actor',p_actor,'role',p_role);
  line jsonb; material jsonb; job jsonb; bill jsonb; snapshot jsonb; price_quote jsonb; allocation jsonb; pinned jsonb;
  prepared jsonb := '[]'; sale_lines jsonb := '[]'; items jsonb := '[]'; garments jsonb := '[]';
  total_service numeric := 0; total_addon numeric := 0; material_total numeric := 0;
  paid numeric; bill_number bigint; customer_id text; customer_phone text; customer_data jsonb;
begin
  if p_role is null or p_role not in ('admin','owner','fc','staff','employee') then raise exception 'Offline checkout access required'; end if;
  if octet_length(p_request::text)>16*1024*1024 then raise exception 'Checkout exceeds 16MB'; end if;
  if request_id is null or order_id is null or store is null or store not in ('fc','br')
    or nullif(trim(p_actor),'') is null or nullif(trim(p_request->>'customerName'),'') is null
    or jsonb_typeof(p_request->'phone') is distinct from 'string'
    or nullif(trim(p_request->>'paymentMode'),'') is null
    or jsonb_typeof(p_request->'advancePaid') is distinct from 'number'
    or jsonb_typeof(p_request->'items') is distinct from 'array'
    or jsonb_typeof(p_request->'customerJobs') is distinct from 'array'
    or jsonb_array_length(p_request->'items')>100 or jsonb_array_length(p_request->'customerJobs')>50
    or (jsonb_array_length(p_request->'items')=0 and jsonb_array_length(p_request->'customerJobs')=0) then
    raise exception 'Invalid unified checkout';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('offline-order-request:'||request_id,0));
  select * into saved from public.offline_order_changes where offline_order_changes.request_id=request_id;
  if found then
    if saved.request is distinct from request_data then raise exception 'Request ID belongs to a different checkout'; end if;
    return saved.after_data;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(order_id::text,0));
  if exists(select 1 from public.offline_orders where id=order_id::text) then raise exception 'Order ID already exists'; end if;
  perform set_config('poshakh.unified_order',order_id::text,true);
  customer_id := nullif(p_request->>'customerId','');
  customer_phone := public.offline_customer_phone(p_request->>'phone');
  if customer_id is null then
    perform pg_advisory_xact_lock(hashtextextended('offline-customer-phone:'||customer_phone,0));
    if customer_phone<>'' then
      select id into customer_id from public.offline_customers
        where public.offline_customer_phone(coalesce(data->>'phone',data->>'customerPhone'))=customer_phone order by id limit 1 for update;
    end if;
    if customer_id is null then
      customer_id := gen_random_uuid()::text;
      insert into public.offline_customers(id,data) values(customer_id,jsonb_build_object('name',trim(p_request->>'customerName'),
        'phone',p_request->>'phone','storeTags',jsonb_build_array(store),'createdFromStore',store,'createdAt',now()));
    end if;
  end if;
  select data into customer_data from public.offline_customers where id=customer_id for update;
  if not found then raise exception 'Customer not found'; end if;
  update public.offline_customers set data=customer_data || jsonb_build_object('storeTags',
    case when coalesce(customer_data->'storeTags','[]') ? store then customer_data->'storeTags'
      else coalesce(customer_data->'storeTags','[]') || jsonb_build_array(store) end,'updatedAt',now()) where id=customer_id;
  select coalesce(jsonb_agg(barcode),'[]') into pinned
    from jsonb_array_elements(p_request->'items') i
    cross join lateral jsonb_array_elements_text(coalesce(i->'barcodes','[]')) barcode;
  if exists(select value from jsonb_array_elements_text(pinned) group by value having count(*)>1) then
    raise exception 'Duplicate supplied barcode across checkout lines';
  end if;
  -- All checkouts acquire product locks in a stable order before reconciling identities.
  for line in select value from jsonb_array_elements(p_request->'items') order by value->>'stockId',value->>'size',value->>'id' loop
    if jsonb_typeof(line) is distinct from 'object'
      or coalesce(line->>'id','') !~* '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
      or coalesce(line->>'stockId','') !~ '^(fc_fab:|online_outfit:).+'
      or jsonb_typeof(line->'qty') is distinct from 'number'
      or jsonb_typeof(line->'jobs') is distinct from 'array' or jsonb_array_length(line->'jobs')>50
      or (line ? 'barcodes' and jsonb_typeof(line->'barcodes') is distinct from 'array') then raise exception 'Invalid checkout material line'; end if;
    if exists(select 1 from jsonb_array_elements(coalesce(line->'barcodes','[]')) where jsonb_typeof(value)<>'string') then raise exception 'Invalid barcode'; end if;
    material := public.unified_checkout_labels(line || jsonb_build_object('_excludedBarcodes',pinned ||
      (select coalesce(jsonb_agg(barcode),'[]') from jsonb_array_elements(prepared) p
        cross join lateral jsonb_array_elements_text(p->'barcodes') barcode)),store,p_actor);
    -- Master billing performs the only deduction; duplicate product/size lines are rejected.
    if exists(select 1 from jsonb_array_elements(prepared) previous where previous->>'stockId'=material->>'stockId'
      and previous->>'size' is not distinct from material->>'size') then raise exception 'Combine duplicate stock/size lines before checkout'; end if;
    prepared := prepared || jsonb_build_array(material);
    for job in select value from jsonb_array_elements(line->'jobs') loop
      garments := garments || jsonb_build_array(public.unified_checkout_job(job,material));
    end loop;
  end loop;
  for job in select value from jsonb_array_elements(p_request->'customerJobs') loop
    garments := garments || jsonb_build_array(public.unified_checkout_job(job,null));
  end loop;
  if jsonb_array_length(garments)>50 then raise exception 'Choose no more than 50 jobs'; end if;
  if exists(select lower(id) from (
    select value->>'id' id from jsonb_array_elements(prepared)
    union all select value->>'id' from jsonb_array_elements(garments)
  ) identities group by lower(id) having count(*)>1) then raise exception 'Line and job IDs must be unique'; end if;
  select coalesce(sum((value->>'serviceCharge')::numeric),0),coalesce(sum((value->>'addonCharges')::numeric),0)
    into total_service,total_addon from jsonb_array_elements(garments);
  select coalesce(sum((value->>'price')::numeric*(value->>'qty')::numeric),0)
    into material_total from jsonb_array_elements(prepared);
  perform pg_advisory_xact_lock(hashtextextended('offline-loyalty:'||customer_phone,0));
  price_quote := public.offline_discount_quote(jsonb_build_object('id',order_id::text,'storeId',store,
    'phone',p_request->>'phone','items',prepared,'totalBill',round(material_total+total_service+total_addon,2)),
    coalesce(p_request->'discountSelection','{}'),p_role);
  if p_request ? 'expectedTotal' and (jsonb_typeof(p_request->'expectedTotal') is distinct from 'number'
    or (p_request->>'expectedTotal')::numeric is distinct from (price_quote->>'total')::numeric) then
    raise exception 'Prices or discounts changed. Refresh the basket and review the total before saving.';
  end if;
  if jsonb_array_length(prepared)>0 then
    for material in select value from jsonb_array_elements(prepared) loop
      if material->>'unitType'='fabric_roll' then
        for allocation in select value from jsonb_array_elements(material->'allocations') loop
          sale_lines := sale_lines || jsonb_build_array(material || jsonb_build_object('qty',allocation->'qty',
            'barcodes',jsonb_build_array(allocation->>'barcode')));
        end loop;
      else
        sale_lines := sale_lines || jsonb_build_array(material);
      end if;
    end loop;
    bill := public.master_offline_sell_readymades(order_id,store,p_request->>'customerName',p_request->>'phone',
      sale_lines,0,p_request->>'paymentMode',p_actor,customer_id);
    for material in select value from jsonb_array_elements(prepared) loop
      select value into snapshot from jsonb_array_elements(bill->'items') where value->>'stockId'=material->>'stockId'
        and value->>'size' is not distinct from material->>'size';
      if snapshot is null then raise exception 'Authoritative bill line missing'; end if;
      items := items || jsonb_build_array(snapshot || jsonb_build_object('id',material->>'id',
        'qty',material->'qty','barcodes',material->'barcodes','allocations',material->'allocations',
        'category',material->>'category','imageUrl',material->>'imageUrl','fabricPhotoUrl',material->>'fabricPhotoUrl','status','Pending'));
    end loop;
    material_total := (bill->>'totalBill')::numeric;
  else
    insert into public.offline_store_bill_counters(store_id,last_number) values(store,1)
      on conflict(store_id) do update set last_number=offline_store_bill_counters.last_number+1 returning last_number into bill_number;
    bill := jsonb_build_object('orderNumber',upper(store)||'-R-'||lpad(bill_number::text,6,'0'),
      'storeId',store,'storeName',case when store='fc' then 'Poshakh FC Offline' else 'Poshakh BR Offline' end,
      'customerName',trim(p_request->>'customerName'),'customerId',customer_id,
      'phone',p_request->>'phone','paymentMode',p_request->>'paymentMode','createdAt',now(),'createdBy',p_actor);
    insert into public.offline_orders(id,data) values(order_id::text,bill);
  end if;
  bill := bill || jsonb_build_object('unifiedCheckout',true,'orderType',case when jsonb_array_length(garments)>0 then 'combined' else 'readymade' end,
    'items',items,'garments',garments,'readymadeTotal',material_total,'materialTotal',material_total,
    'totalServiceCharge',total_service,'totalAddonCharges',total_addon,'serviceCharge',total_service,'addonCharges',total_addon,
    'fabricRevenue',0,'totalBill',round(material_total+total_service+total_addon,2),'totalAmount',round(material_total+total_service+total_addon,2),
    'status','Taken','updatedAt',clock_timestamp(),'stockSource','unified_checkout');
  update public.offline_orders set data=bill where id=order_id::text;
  paid := (p_request->>'advancePaid')::numeric;
  if paid<>round(paid,2) then raise exception 'Payment supports two decimal places'; end if;
  bill := public.apply_offline_discount(order_id::text,coalesce(p_request->'discountSelection','{}'),paid,p_role,p_actor);
  bill := public.unified_order_snapshot(bill || jsonb_build_object('status',case when jsonb_array_length(garments)>0 or (bill->>'balanceDue')::numeric>0 then 'Taken' else 'Paid' end,
    'dueDate',(select min(value->>'dueDate') from jsonb_array_elements(garments))));
  update public.offline_orders set data=bill where id=order_id::text;
  insert into public.offline_order_changes values(request_id,order_id::text,'unified_checkout',p_actor,p_role,request_data,null,bill,now());
  perform set_config('poshakh.unified_order','',true);
  return bill;
end;
$$;

create function public.fulfill_unified_offline_order(p_request jsonb,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  request_id uuid := (p_request->>'requestId')::uuid;
  order_id text := (p_request->>'orderId')::uuid::text;
  previous jsonb; result jsonb; change jsonb; line jsonb; field text; matched integer;
  saved public.offline_order_changes%rowtype;
  request_data jsonb := jsonb_build_object('fulfillment',p_request,'actor',p_actor,'role',p_role);
  states text[] := array['Pending','In progress','Ready','Delivered'];
begin
  if p_role is null or p_role not in ('admin','owner','fc','staff','employee') then raise exception 'Offline checkout access required'; end if;
  if request_id is null or order_id is null or nullif(p_request->>'expectedRevision','') is null
    or jsonb_typeof(p_request->'fulfillment') is distinct from 'array'
    or jsonb_array_length(p_request->'fulfillment') not between 1 and 150 then raise exception 'Invalid fulfillment request'; end if;
  perform pg_advisory_xact_lock(hashtextextended('offline-order-request:'||request_id,0));
  select * into saved from public.offline_order_changes where offline_order_changes.request_id=request_id;
  if found then
    if saved.request is distinct from request_data then raise exception 'Request ID belongs to another order change'; end if;
    return saved.after_data;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(order_id,0));
  select data into previous from public.offline_orders where id=order_id for update;
  if previous is null or previous->'unifiedCheckout' is distinct from 'true'::jsonb then raise exception 'Unified order not found'; end if;
  if previous->>'status'='Cancelled' then raise exception 'Cancelled orders are read-only'; end if;
  if previous->>'updatedAt' is distinct from p_request->>'expectedRevision'
    and previous->>'checkoutRevision' is distinct from p_request->>'expectedRevision' then raise exception 'Order changed; reload before saving'; end if;
  if exists(select lower(value->>'lineId') from jsonb_array_elements(p_request->'fulfillment') group by 1 having count(*)>1) then raise exception 'Duplicate fulfillment line'; end if;
  result := previous;
  for change in select value from jsonb_array_elements(p_request->'fulfillment') loop
    if change->>'status' is null or not (change->>'status'=any(states)) then raise exception 'Invalid fulfillment status'; end if;
    matched := 0;
    foreach field in array array['items','garments'] loop
      for line in select value from jsonb_array_elements(result->field) loop
        if line->>'id'=change->>'lineId' then
          matched := matched+1;
          if array_position(states,change->>'status')<array_position(states,line->>'status') then raise exception 'Fulfillment cannot move backwards'; end if;
          if field='garments' and change->>'status'<>'Pending'
            and (line->'measurementsConfirmed' is distinct from 'true'::jsonb or line->'measurements'='{}'::jsonb) then
            raise exception 'Confirmed manual measurements required before work progresses';
          end if;
          if change->>'status'='Delivered' and (previous->>'balanceDue')::numeric>0 then raise exception 'Full bill payment required before delivery'; end if;
          if field='items' and change->>'status'='Delivered' and exists(
            select 1 from jsonb_array_elements(result->'garments') g where g->>'materialLineId'=line->>'id'
              and g->>'status' not in ('Ready','Delivered')
              and not exists(select 1 from jsonb_array_elements(p_request->'fulfillment') c
                where c->>'lineId'=g->>'id' and c->>'status' in ('Ready','Delivered'))
          ) then raise exception 'Attached jobs must be ready before material delivery'; end if;
          select jsonb_agg(case when value->>'id'=line->>'id' then value || jsonb_build_object('status',change->>'status',
            'fulfilledAt',clock_timestamp(),'fulfilledBy',p_actor) else value end order by ordinal)
            into line from jsonb_array_elements(result->field) with ordinality entries(value,ordinal);
          result := jsonb_set(result,array[field],line);
        end if;
      end loop;
    end loop;
    if matched<>1 then raise exception 'Fulfillment line not found'; end if;
  end loop;
  result := result || jsonb_build_object('updatedAt',clock_timestamp());
  if not exists(select 1 from (
    select value from jsonb_array_elements(result->'items') union all select value from jsonb_array_elements(result->'garments')
  ) lines where value->>'status'<>'Delivered') then result := result || '{"status":"Delivered"}'; end if;
  result := public.unified_order_snapshot(result);
  update public.offline_orders set data=result where id=order_id;
  insert into public.offline_order_changes values(request_id,order_id,'unified_fulfillment',p_actor,p_role,request_data,previous,result,now());
  return result;
end;
$$;

-- Preserve the historical restocking policy, but never auto-return material attached to work.
alter function public.cancel_offline_order(uuid,text,text,text,boolean,boolean,text,text) rename to cancel_offline_order_before_unified;
create function public.cancel_offline_order(p_request_id uuid,p_order_id text,p_expected text,p_reason text,p_stock_returned boolean,p_refund_confirmed boolean,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  previous jsonb; result jsonb; saved public.offline_order_changes%rowtype; paid numeric;
  request_data jsonb := jsonb_build_object('orderId',p_order_id,'expected',p_expected,'reason',p_reason,'stockReturned',p_stock_returned,'refundConfirmed',p_refund_confirmed,'actor',p_actor,'role',p_role);
begin
  if p_role is null or p_role not in ('admin','owner') then raise exception 'Only administrators can cancel orders'; end if;
  perform pg_advisory_xact_lock(hashtextextended('offline-order-request:'||p_request_id,0));
  select * into saved from public.offline_order_changes where request_id=p_request_id;
  if found then
    if saved.request is distinct from request_data then raise exception 'Request ID belongs to another order change'; end if;
    return saved.after_data;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_order_id,0));
  select data into previous from public.offline_orders where id=p_order_id for update;
  if previous->'unifiedCheckout' is distinct from 'true'::jsonb then
    return public.cancel_offline_order_before_unified(p_request_id,p_order_id,p_expected,p_reason,p_stock_returned,p_refund_confirmed,p_actor,p_role);
  end if;
  perform set_config('poshakh.unified_order',p_order_id,true);
  if previous->>'status'='Cancelled' or (previous->>'updatedAt' is distinct from p_expected
    and previous->>'checkoutRevision' is distinct from p_expected) then raise exception 'Order changed; reload before cancelling'; end if;
  if p_stock_returned is true then
    if exists(select 1 from jsonb_array_elements(previous->'garments') where value->>'status' is distinct from 'Pending') then
      raise exception 'Progressed stitching jobs require manual stock reconciliation; use stockReturned:false';
    end if;
    if exists(select 1 from jsonb_array_elements(previous->'items') where value->>'status' is distinct from 'Pending') then
      raise exception 'Progressed material lines require manual stock reconciliation; use stockReturned:false';
    end if;
    if jsonb_array_length(previous->'items')>0 then
      result := public.cancel_offline_order_before_unified(p_request_id,p_order_id,
        coalesce(previous->>'updatedAt',previous->>'createdAt'),p_reason,p_stock_returned,p_refund_confirmed,p_actor,p_role);
      perform set_config('poshakh.unified_order','',true);
      return result;
    end if;
  end if;
  if p_request_id is null or nullif(trim(p_reason),'') is null or p_stock_returned is null then
    raise exception 'Confirm whether stock is being returned';
  end if;
  if previous->>'status'='Cancelled' or (previous->>'updatedAt' is distinct from p_expected
    and previous->>'checkoutRevision' is distinct from p_expected) then raise exception 'Order changed; reload before cancelling'; end if;
  paid := (previous->>'advancePaid')::numeric;
  if paid>0 and p_refund_confirmed is distinct from true then raise exception 'Confirm full customer refund'; end if;
  result := previous || jsonb_build_object('status','Cancelled','balanceDue',0,'balanceAmount',0,'cancelledAt',clock_timestamp(),
    'updatedAt',clock_timestamp(),'cancelledBy',p_actor,'cancellationReason',trim(p_reason),'refundedAmount',paid,
    'stockReturned',p_stock_returned,'stockDisposition',case when p_stock_returned then 'No stock items on this bill'
      else 'Retained: manual reconciliation required; cut material is not sellable stock' end);
  perform set_config('poshakh.cancelling_order',p_order_id,true);
  result := public.unified_order_snapshot(result);
  update public.offline_orders set data=result where id=p_order_id;
  perform set_config('poshakh.cancelling_order','',true);
  insert into public.offline_order_changes values(p_request_id,p_order_id,'cancel',p_actor,p_role,request_data,previous,result,now());
  perform set_config('poshakh.unified_order','',true);
  return result;
end;
$$;

create function public.update_unified_offline_order(p_request jsonb,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  request_id uuid := (p_request->>'requestId')::uuid;
  order_id text := (p_request->>'orderId')::uuid::text;
  action text := coalesce(p_request->>'action','fulfillment');
  saved public.offline_order_changes%rowtype;
  request_data jsonb := jsonb_build_object('unifiedUpdate',p_request,'actor',p_actor,'role',p_role);
  previous jsonb; result jsonb; patch jsonb; job jsonb; updated_job jsonb; fulfillment jsonb;
  updates jsonb := coalesce(p_request->'jobUpdates','[]');
  paid numeric; field text; found_job boolean;
begin
  if p_role is null or p_role not in ('admin','owner','fc','staff','employee') then raise exception 'Offline checkout access required'; end if;
  if octet_length(p_request::text)>16*1024*1024 then raise exception 'Checkout exceeds 16MB'; end if;
  if request_id is null or order_id is null or action not in ('fulfillment','payment','cancel')
    or nullif(p_request->>'expectedRevision','') is null then raise exception 'Invalid unified update'; end if;
  perform pg_advisory_xact_lock(hashtextextended('offline-order-request:'||request_id,0));
  select * into saved from public.offline_order_changes where offline_order_changes.request_id=request_id;
  if found then
    if saved.request is distinct from request_data then raise exception 'Request ID belongs to another order change'; end if;
    return saved.after_data;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(order_id,0));
  select data into previous from public.offline_orders where id=order_id for update;
  if previous is null or previous->'unifiedCheckout' is distinct from 'true'::jsonb then raise exception 'Unified order not found'; end if;
  if previous->>'status'='Cancelled' then raise exception 'Cancelled orders are read-only'; end if;
  if previous->>'updatedAt' is distinct from p_request->>'expectedRevision'
    and previous->>'checkoutRevision' is distinct from p_request->>'expectedRevision' then raise exception 'Order changed; reload before saving'; end if;
  perform set_config('poshakh.unified_order',order_id,true);
  result := previous;
  if action='cancel' then
    if jsonb_typeof(p_request->'stockReturned') is distinct from 'boolean'
      or jsonb_typeof(p_request->'refundConfirmed') is distinct from 'boolean' then raise exception 'Cancellation confirmations required'; end if;
    result := public.cancel_offline_order(request_id,order_id,p_request->>'expectedRevision',p_request->>'reason',
      (p_request->>'stockReturned')::boolean,(p_request->>'refundConfirmed')::boolean,p_actor,p_role);
    update public.offline_order_changes set request=request_data where offline_order_changes.request_id=request_id;
    return result;
  elsif action='payment' then
    if jsonb_typeof(p_request->'advancePaid') is distinct from 'number'
      or nullif(trim(p_request->>'paymentMode'),'') is null then raise exception 'Cumulative payment and mode required'; end if;
    paid := (p_request->>'advancePaid')::numeric;
    if paid<(previous->>'advancePaid')::numeric or paid>(previous->>'totalBill')::numeric
      or paid::text in ('NaN','Infinity','-Infinity') or paid<>round(paid,2) then raise exception 'Payment must increase and stay within the bill total'; end if;
    result := previous || jsonb_build_object('advancePaid',paid,'paidAmount',paid,
      'balanceDue',(previous->>'totalBill')::numeric-paid,'balanceAmount',(previous->>'totalBill')::numeric-paid,
      'paymentMode',p_request->>'paymentMode','updatedAt',clock_timestamp());
    if jsonb_array_length(result->'garments')=0 and paid=(result->>'totalBill')::numeric and result->>'status'<>'Delivered' then
      result := result || '{"status":"Paid"}';
    end if;
  else
    if jsonb_typeof(updates) is distinct from 'array' or jsonb_array_length(updates)>50
      or (jsonb_array_length(updates)=0 and jsonb_array_length(coalesce(p_request->'fulfillment','[]'))=0) then raise exception 'Job updates or fulfillment required'; end if;
    if exists(select value->>'id' from jsonb_array_elements(updates) group by 1 having count(*)>1) then raise exception 'Duplicate job update'; end if;
    for patch in select value from jsonb_array_elements(updates) loop
      if jsonb_typeof(patch) is distinct from 'object' or exists(select 1 from jsonb_object_keys(patch) key
        where key not in ('id','measurements','measurementUnit','measurementsConfirmed','instructions','designPhotos','measurementPhotos')) then
        raise exception 'Only measurements, photos and instructions may be updated without repricing';
      end if;
      if not (patch ?& array['id','measurements','measurementUnit','measurementsConfirmed']) then raise exception 'Complete measurement update required'; end if;
      found_job := false;
      for job in select value from jsonb_array_elements(result->'garments') loop
        if job->>'id'=patch->>'id' then
          if job->>'status' is distinct from 'Pending' then
            raise exception 'Job measurements, instructions and reference photos are read-only after work starts';
          end if;
          found_job := true;
          updated_job := public.unified_checkout_job(job || patch,null);
          if job->>'status'<>'Pending' and updated_job->'measurementsConfirmed' is distinct from 'true'::jsonb then
            raise exception 'Measurements cannot be unconfirmed after work starts';
          end if;
          updated_job := job || patch;
          select jsonb_agg(case when value->>'id'=job->>'id' then updated_job else value end order by ordinal)
            into fulfillment from jsonb_array_elements(result->'garments') with ordinality entries(value,ordinal);
          result := jsonb_set(result,'{garments}',fulfillment);
        end if;
      end loop;
      if not found_job then raise exception 'Job not found'; end if;
    end loop;
    -- Save measurement changes under the original revision so the fulfillment routine validates the same revision.
    update public.offline_orders set data=result where id=order_id;
    if jsonb_array_length(coalesce(p_request->'fulfillment','[]'))>0 then
      result := public.fulfill_unified_offline_order(p_request,p_actor,p_role);
      update public.offline_order_changes set request=request_data,before_data=previous where offline_order_changes.request_id=request_id;
      perform set_config('poshakh.unified_order','',true);
      return result;
    end if;
    result := result || jsonb_build_object('updatedAt',clock_timestamp());
  end if;
  result := public.unified_order_snapshot(result);
  update public.offline_orders set data=result where id=order_id;
  insert into public.offline_order_changes values(request_id,order_id,'unified_'||action,p_actor,p_role,request_data,previous,result,now());
  perform set_config('poshakh.unified_order','',true);
  return result;
end;
$$;

revoke all on function public.unified_order_snapshot(jsonb) from public,anon,authenticated,service_role;
revoke all on function public.guard_unified_order_changes() from public,anon,authenticated,service_role;
revoke all on function public.unified_checkout_labels(jsonb,text,text) from public,anon,authenticated,service_role;
revoke all on function public.unified_checkout_job(jsonb,jsonb) from public,anon,authenticated,service_role;
revoke all on function public.unified_offline_checkout(jsonb,text,text) from public,anon,authenticated;
revoke all on function public.fulfill_unified_offline_order(jsonb,text,text) from public,anon,authenticated;
revoke all on function public.fulfill_unified_offline_order(jsonb,text,text) from service_role;
revoke all on function public.update_unified_offline_order(jsonb,text,text) from public,anon,authenticated;
revoke all on function public.cancel_offline_order_before_unified(uuid,text,text,text,boolean,boolean,text,text) from public,anon,authenticated,service_role;
revoke all on function public.cancel_offline_order(uuid,text,text,text,boolean,boolean,text,text) from public,anon,authenticated;
grant execute on function public.unified_offline_checkout(jsonb,text,text) to service_role;
grant execute on function public.update_unified_offline_order(jsonb,text,text) to service_role;
grant execute on function public.cancel_offline_order(uuid,text,text,text,boolean,boolean,text,text) to service_role;
notify pgrst,'reload schema';
commit;
