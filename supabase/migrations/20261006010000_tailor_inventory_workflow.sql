create table if not exists public.tailor_inventory_settings (
  id boolean primary key default true check (id),
  enabled_at timestamptz not null default now()
);
insert into public.tailor_inventory_settings(id) values (true) on conflict do nothing;

create table if not exists public.tailor_production_batches (
  id text primary key,
  outfit_id text not null,
  fabric_id text not null,
  platform text not null,
  order_number text not null default '',
  cut_document_id text not null,
  work_type text not null,
  sizes jsonb not null,
  received_sizes jsonb not null default '{}',
  fabric_used numeric not null check (fabric_used > 0),
  fabric_per_piece numeric not null check (fabric_per_piece > 0),
  fabric_rate numeric not null check (fabric_rate >= 0),
  cutting_rate numeric not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists public.tailor_stock_events (
  event_key text primary key,
  product_id text not null,
  size text,
  quantity_delta numeric not null,
  event_type text not null,
  reference_id text not null,
  performed_by text not null,
  metadata jsonb not null default '{}',
  created_at timestamptz not null default now()
);

create table if not exists public.tailor_order_links (
  order_id text primary key,
  platform text not null,
  order_number text not null,
  state text not null default 'reserved' check (state in ('reserved', 'dispatched', 'cancelled', 'legacy')),
  dispatch_basis text,
  created_at timestamptz not null default now(),
  unique (platform, order_number)
);

create table if not exists public.tailor_order_reservations (
  order_id text not null references public.tailor_order_links(order_id),
  product_id text not null,
  size text not null,
  quantity integer not null check (quantity >= 0),
  dispatched_quantity integer not null default 0 check (dispatched_quantity >= 0),
  primary key (order_id, product_id, size)
);

insert into public.tailor_order_links(order_id, platform, order_number, state, dispatch_basis)
select id::text, case when lower(platform) like '%amazon%' then 'Amazon' else 'Shopify' end,
  regexp_replace(trim(coalesce("orderNumber", id::text)), '^#', ''), 'legacy', 'Pre-workflow stock baseline'
from public.production_orders
where lower(platform) in ('shopify', 'amazon')
  and ("stockDeductedAt" is not null or status in ('Order Shipped (Completed)', 'Delivered', 'In Transit'))
on conflict do nothing;

create or replace function public.tailor_apply_stock(
  p_key text, p_product text, p_size text, p_delta numeric, p_kind text,
  p_reference text, p_actor text, p_metadata jsonb default '{}'
) returns void language plpgsql security definer set search_path = public as $$
declare
  product public.fabrics;
  breakdown jsonb;
  available numeric;
  remaining numeric;
  consumed numeric;
  unit public.inventory_units;
  unit_id uuid;
  piece integer;
begin
  select * into product from public.fabrics where id::text = p_product for update;
  if not found then raise exception 'Inventory product not found: %', p_product; end if;
  if exists(select 1 from public.tailor_stock_events where event_key = p_key) then return; end if;
  if p_delta = 0 then raise exception 'Stock event quantity must not be zero'; end if;
  if p_size is null then
    available := coalesce(product."currentLength", 0);
    if available + p_delta < 0 then raise exception 'Insufficient fabric for %: %m available, %m required', product.name, available, -p_delta; end if;
    update public.fabrics set "currentLength" = available + p_delta, "updatedAt" = now() where id = product.id;
    remaining := -p_delta;
    for unit in select * from public.inventory_units where product_id = p_product and location_type = 'online'
      and unit_type in ('fabric_roll', 'fabric_cut') and current_quantity > 0 and status in ('available', 'reserved', 'back_room')
      order by id for update
    loop
      exit when remaining <= 0;
      consumed := least(remaining, unit.current_quantity);
      update public.inventory_units set current_quantity = current_quantity - consumed where id = unit.id;
      insert into public.inventory_events(inventory_unit_id, event_type, quantity_delta, reference_type, reference_id, performed_by, metadata)
        values(unit.id, 'quantity_adjustment', -consumed, 'tailor_floor', p_reference, p_actor, jsonb_build_object('aggregateSynced', true, 'stockEvent', p_key));
      remaining := remaining - consumed;
    end loop;
  else
    if p_delta <> trunc(p_delta) then raise exception 'Outfit quantities must be whole pieces'; end if;
    breakdown := coalesce(product."stockBreakdown", '{}');
    available := coalesce((breakdown->>p_size)::numeric, 0);
    if available + p_delta < 0 then raise exception 'Insufficient finished stock for % size %: % available, % required', product.name, p_size, available, -p_delta; end if;
    update public.fabrics set "stockBreakdown" = jsonb_set(breakdown, array[p_size], to_jsonb(available + p_delta)), "updatedAt" = now()
      where id = product.id;
    if p_delta > 0 then
      for piece in 1..p_delta::integer loop
        insert into public.inventory_units(barcode, unit_type, product_id, sku, item_name, size, location_type, location_name, source_reference, metadata)
          values('TF-' || md5(p_key) || '-' || piece, 'outfit', p_product, product.sku, product.name, p_size, 'online', 'Online', p_reference, p_metadata)
          returning id into unit_id;
        insert into public.inventory_events(inventory_unit_id, event_type, to_location_type, quantity_delta, reference_type, reference_id, performed_by, metadata)
          values(unit_id, 'received', 'online', 1, 'tailor_floor', p_reference, p_actor, jsonb_build_object('aggregateSynced', true, 'stockEvent', p_key));
      end loop;
      remaining := 0;
    else
      remaining := -p_delta;
      for unit in select * from public.inventory_units where product_id = p_product and size = p_size and location_type = 'online'
        and unit_type = 'outfit' and current_quantity > 0 and status in ('available', 'reserved', 'back_room', 'returned')
        order by (metadata->>'orderId' = p_reference) desc nulls last, created_at, id for update
      loop
        exit when remaining <= 0;
        update public.inventory_units set status = 'sold', current_quantity = 0, sold_at = now(), metadata = metadata || jsonb_build_object('orderId', p_reference) where id = unit.id;
        insert into public.inventory_events(inventory_unit_id, event_type, from_location_type, quantity_delta, reference_type, reference_id, performed_by, metadata)
          values(unit.id, 'sold', 'online', -1, 'order', p_reference, p_actor, jsonb_build_object('aggregateSynced', true, 'stockEvent', p_key));
        remaining := remaining - 1;
      end loop;
    end if;
  end if;
  insert into public.tailor_stock_events values(p_key, p_product, p_size, p_delta, p_kind, p_reference, p_actor,
    p_metadata || jsonb_build_object('untrackedQuantity', greatest(remaining, 0)), now());
end;
$$;

create or replace function public.tailor_sync_order(
  p_order_id text, p_lines jsonb, p_dispatch boolean default false,
  p_actor text default 'Platform sync', p_new_import boolean default false
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  order_row public.production_orders;
  link public.tailor_order_links;
  line jsonb;
  reservation public.tailor_order_reservations;
  channel text;
  amount integer;
  historical boolean;
  available numeric;
  other_demand numeric;
  underway numeric;
  product public.fabrics;
  demand_task text;
begin
  select * into order_row from public.production_orders where id::text = p_order_id for update;
  if not found then raise exception 'Order not found'; end if;
  channel := case when lower(order_row.platform) like '%amazon%' then 'Amazon' when lower(order_row.platform) like '%myntra%' then 'Myntra' else 'Shopify' end;
  historical := order_row."stockDeductedAt" is not null;
  if p_new_import and p_dispatch and coalesce(order_row."createdAt"::timestamptz, now()) < (select enabled_at from public.tailor_inventory_settings) then historical := true; end if;
  insert into public.tailor_order_links(order_id, platform, order_number, state)
    values(p_order_id, channel, regexp_replace(trim(coalesce(order_row."orderNumber", p_order_id)), '^#', ''), case when historical then 'legacy' else 'reserved' end)
    on conflict(order_id) do nothing;
  select * into link from public.tailor_order_links where order_id = p_order_id for update;
  if link.state in ('legacy', 'dispatched') then return jsonb_build_object('state', link.state); end if;
  if order_row.status = 'Cancelled' then
    update public.tailor_order_links set state = 'cancelled' where order_id = p_order_id;
    update public.tailor_floor_documents set data = data || '{"status":"cancelled"}',updated_at = now()
      where collection_name = 'priority_tasks' and data->>'linkedOrderId' = p_order_id and data->>'status' = 'pending';
    return jsonb_build_object('state', 'cancelled');
  end if;
  if p_dispatch and link.dispatch_basis = 'Dispatch reversed manually' and p_actor <> 'Manual dispatch' then
    return jsonb_build_object('state','correction_requires_manual_dispatch');
  end if;
  if jsonb_array_length(p_lines) = 0 then raise exception 'Match all order products and sizes before dispatch'; end if;
  update public.tailor_order_reservations set quantity = dispatched_quantity where order_id = p_order_id;
  for line in select value from jsonb_array_elements(p_lines) loop
    if nullif(line->>'productId', '') is null or nullif(line->>'size', '') is null or (line->>'quantity')::integer <= 0 then
      raise exception 'Every order line requires a matched product, size and positive quantity';
    end if;
    insert into public.tailor_order_reservations(order_id, product_id, size, quantity)
      values(p_order_id, line->>'productId', line->>'size', (line->>'quantity')::integer)
      on conflict(order_id, product_id, size) do update set quantity = greatest(tailor_order_reservations.dispatched_quantity, excluded.quantity);
  end loop;
  update public.tailor_order_links set state = 'reserved' where order_id = p_order_id;
  if not p_dispatch then
    for reservation in select * from public.tailor_order_reservations where order_id = p_order_id order by product_id,size loop
      select * into product from public.fabrics where id::text = reservation.product_id for update;
      available := coalesce((product."stockBreakdown"->>reservation.size)::numeric,0);
      select coalesce(sum(greatest(res.quantity - res.dispatched_quantity,0)),0) into other_demand
        from public.tailor_order_reservations res join public.tailor_order_links orders on orders.order_id = res.order_id
        where res.product_id = reservation.product_id and res.size = reservation.size and res.order_id <> p_order_id and orders.state = 'reserved';
      amount := greatest(0,reservation.quantity - reservation.dispatched_quantity - greatest(available - other_demand,0));
      demand_task := 'order-demand:' || p_order_id || ':' || reservation.product_id || ':' || reservation.size;
      select coalesce(sum(greatest(coalesce((production.sizes->>reservation.size)::integer,0) - coalesce((production.received_sizes->>reservation.size)::integer,0),0)),0) into underway
        from public.tailor_production_batches production join public.tailor_floor_documents proof on proof.collection_name = 'ledger' and proof.document_id = production.cut_document_id
        where production.outfit_id = reservation.product_id and production.platform = case when channel = 'Shopify' then 'Shopify / Website' else channel end
          and regexp_replace(trim(production.order_number),'^#','') = link.order_number and coalesce(proof.data->>'qcStatus','pending') <> 'rejected';
      select underway + coalesce(sum((data->>'quantity')::integer),0) into underway from public.tailor_floor_documents
        where collection_name = 'priority_tasks' and data->>'linkedOrderId' = p_order_id and data->>'productId' = reservation.product_id
          and data->>'size' = reservation.size and data->>'status' = 'in_progress';
      amount := greatest(0,amount - underway);
      if amount > 0 then
        insert into public.tailor_floor_documents(collection_name,document_id,data)
          values('priority_tasks',demand_task,jsonb_build_object('product',product.name,'productId',product.id::text,'size',reservation.size,
            'quantity',amount,'platform',case when channel = 'Shopify' then 'Shopify / Website' else channel end,'orderNumber',order_row."orderNumber",
            'workType','Both','pieceRate',coalesce(nullif(product."stitchingCost",0),250),'status','pending','assignee','Any','priority','3',
            'linkedOrderId',p_order_id,'createdBy','Order demand','createdAt',now(),'inventoryVersion',1))
          on conflict(collection_name,document_id) do update set data = tailor_floor_documents.data || jsonb_build_object('quantity',amount,'status','pending'),updated_at=now()
            where tailor_floor_documents.data->>'status' in ('pending','completed','cancelled');
      else
        update public.tailor_floor_documents set data = data || '{"status":"cancelled"}',updated_at = now()
          where collection_name = 'priority_tasks' and document_id = demand_task and data->>'status' = 'pending';
      end if;
    end loop;
  end if;
  if p_dispatch then
    for reservation in select * from public.tailor_order_reservations where order_id = p_order_id order by product_id, size for update loop
      amount := reservation.quantity - reservation.dispatched_quantity;
      if amount > 0 then
        perform public.tailor_apply_stock('dispatch:' || p_order_id || ':' || reservation.product_id || ':' || reservation.size || ':' || reservation.quantity,
          reservation.product_id, reservation.size, -amount, 'dispatch', p_order_id, p_actor);
        update public.tailor_order_reservations set dispatched_quantity = quantity
          where order_id = p_order_id and product_id = reservation.product_id and size = reservation.size;
      end if;
    end loop;
    update public.tailor_order_links set state = 'dispatched', dispatch_basis = 'Confirmed platform dispatch' where order_id = p_order_id;
    update public.production_orders set "stockDeductedAt" = now(), "updatedAt" = now() where id = order_row.id;
  end if;
  return jsonb_build_object('state', case when p_dispatch then 'dispatched' else 'reserved' end);
end;
$$;

create or replace function public.tailor_myntra_order(p_number text) returns text
language plpgsql security definer set search_path = public as $$
declare
  matched_id text;
  number text := regexp_replace(trim(p_number),'^#','');
begin
  if nullif(number,'') is null then raise exception 'Myntra order number is required'; end if;
  perform pg_advisory_xact_lock(hashtextextended('myntra:' || number,0));
  if (select count(*) from public.production_orders where lower(platform) like '%myntra%' and regexp_replace(trim("orderNumber"),'^#','') = number) > 1 then
    raise exception 'Multiple Myntra orders match this number; reconcile duplicates before dispatch';
  end if;
  select id::text into matched_id from public.production_orders where lower(platform) like '%myntra%' and regexp_replace(trim("orderNumber"),'^#','') = number;
  if matched_id is null then
    matched_id := 'myntra-' || md5(number);
    insert into public.production_orders(id,"orderNumber",platform,source,status,quantity,"createdAt","updatedAt",notes)
      values(matched_id,number,'Myntra','Tailor Floor','Order Placed',0,now(),now(),'Tailor Floor dispatch; sale value not entered');
  elsif exists(select 1 from public.production_orders where id::text = matched_id and "stockDeductedAt" is not null)
    and not exists(select 1 from public.tailor_order_links where order_id = matched_id and state <> 'legacy') then
    raise exception 'This existing Myntra order was already deducted; reconcile it before adding a dispatch';
  end if;
  insert into public.tailor_order_links(order_id,platform,order_number) values(matched_id,'Myntra',number) on conflict(order_id) do nothing;
  return matched_id;
end;
$$;

create or replace function public.tailor_record_order_cost(p_order_id text,p_quantity integer,p_cost numeric) returns void
language plpgsql security definer set search_path = public as $$
declare
  order_row public.production_orders;
  pieces integer;
  amount numeric;
begin
  select * into order_row from public.production_orders where id::text = p_order_id for update;
  pieces := coalesce((order_row.data->'tailorCostTotals'->>'pieces')::integer,0) + p_quantity;
  amount := coalesce((order_row.data->'tailorCostTotals'->>'cost')::numeric,0) + p_quantity * p_cost;
  update public.production_orders set "productionCostPerPiece" = amount / pieces,"fabricCost" = null,"stitchingCost" = null,
    data = coalesce(data,'{}') || jsonb_build_object('tailorCostTotals',jsonb_build_object('pieces',pieces,'cost',amount)),"updatedAt" = now() where id = order_row.id;
end;
$$;

create or replace function public.tailor_refresh_myntra_items(p_order_id text) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.production_orders set items = (select jsonb_agg(jsonb_build_object('outfitId',product.id,'outfitName',product.name,'title',product.name,
      'size',reservation.size,'quantity',reservation.quantity,'productionCostPerPiece',product."productionCostPerPiece") order by product.name,reservation.size)
      from public.tailor_order_reservations reservation join public.fabrics product on product.id::text = reservation.product_id where reservation.order_id = p_order_id),
    quantity = greatest(coalesce(quantity,0),(select coalesce(sum(quantity),0) from public.tailor_order_reservations where order_id = p_order_id))
    where id::text = p_order_id;
end;
$$;

create or replace function public.tailor_write_document(
  p_collection text, p_id text, p_data jsonb, p_patch boolean default false, p_actor text default 'Workspace'
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  previous jsonb;
  document jsonb;
  product public.fabrics;
  fabric public.fabrics;
  batch public.tailor_production_batches;
  task public.tailor_floor_documents;
  source jsonb;
  size_entry record;
  total integer := 0;
  quantity integer;
  sources_total integer := 0;
  source_sizes jsonb := '{}';
  sources jsonb;
  rate numeric;
  fabric_amount numeric;
  batch_id text;
  floor_order_id text;
  order_row public.production_orders;
  cost numeric;
  fabric_cpp numeric;
  labour_cpp numeric;
  mirror_cost numeric;
  mirror_labour numeric;
  field_name text;
  work text;
begin
  if p_collection not in ('ledger', 'priority_tasks', 'config') then raise exception 'Invalid collection'; end if;
  perform pg_advisory_xact_lock(hashtextextended('floor:' || p_collection || ':' || p_id, 0));
  select data into previous from public.tailor_floor_documents where collection_name = p_collection and document_id = p_id for update;
  if p_patch and previous is null then raise exception 'Document not found'; end if;
  if not p_patch and previous is not null and p_collection <> 'config' then
    if p_collection = 'ledger' and previous->>'type' = 'production' then
      foreach field_name in array array['product','platform','orderNumber','workType','sizes','totalPieces','pieceRate','tailor','sourceTasks','actualFabricUsed'] loop
        if previous->field_name is distinct from p_data->field_name then raise exception 'This submission already exists with different production details. Refresh the ledger before starting another batch'; end if;
      end loop;
    end if;
    return previous || jsonb_build_object('id', p_id);
  end if;
  document := coalesce(previous, '{}') || (p_data - array['inventoryVersion', 'costSnapshot', 'inventoryReceived', 'dispatchBasis', 'stockEventId']);
  if previous is null then document := document || jsonb_build_object('inventoryVersion', 1); end if;
  if p_collection = 'ledger' and document->>'type' = 'production' and document->>'inventoryVersion' = '1' then
    if previous is not null and (previous - array['qcStatus', 'imageUrls', 'note', 'date', 'timestamp']) <> (document - array['qcStatus', 'imageUrls', 'note', 'date', 'timestamp']) then
      raise exception 'Inventory-linked production fields are locked. Correct photos/notes or use a stock correction instead';
    end if;
    if previous->>'inventoryReceived' = 'true' and document->>'qcStatus' <> 'approved' then raise exception 'Received production cannot be rejected; record a return/correction instead'; end if;
    if previous is null then
      if coalesce(document->>'qcStatus', 'pending') <> 'pending' then raise exception 'New production must await QC'; end if;
      for size_entry in select * from jsonb_each_text(document->'sizes') loop
        quantity := size_entry.value::integer;
        if size_entry.key not in ('XXS','XS','S','M','L','XL','XXL') or quantity <= 0 then raise exception 'Invalid production size or quantity'; end if;
        total := total + quantity;
      end loop;
      if total <= 0 or total <> (document->>'totalPieces')::integer then raise exception 'Size quantities must equal total pieces'; end if;
      if (select count(*) from public.fabrics where type = 'outfit' and
        ((nullif(document->>'productId','') is not null and id::text = document->>'productId') or
        (nullif(document->>'productId','') is null and lower(trim(name)) = lower(trim(document->>'product'))))) <> 1 then
        raise exception 'Select a uniquely matched Inventory outfit for this style';
      end if;
      select * into product from public.fabrics where type = 'outfit' and
        ((nullif(document->>'productId','') is not null and id::text = document->>'productId') or
        (nullif(document->>'productId','') is null and lower(trim(name)) = lower(trim(document->>'product'))));
      work := coalesce(document->>'workType', 'Both');
      if work not in ('Cut','Stitch','Both') then raise exception 'Invalid work type'; end if;
      rate := (document->>'pieceRate')::numeric;
      if rate is null or rate < 0 then raise exception 'Tailoring rate is required'; end if;
      if document->>'platform' = 'Myntra' and nullif(trim(document->>'orderNumber'), '') is null then raise exception 'Myntra order number is required'; end if;
      sources := coalesce(document->'sourceTasks', '[]');
      for source in select value from jsonb_array_elements(sources) loop
        select * into task from public.tailor_floor_documents where collection_name = 'priority_tasks' and document_id = source->>'taskId' for update;
        quantity := (source->>'quantity')::integer;
        if not found or task.data->>'status' <> 'in_progress' or quantity <= 0 or quantity > (task.data->>'quantity')::integer then raise exception 'Selected task quantity is no longer available'; end if;
        if task.data->>'product' <> document->>'product' or coalesce(task.data->>'platform','Shopify / Website') <> document->>'platform'
          or coalesce(task.data->>'orderNumber','') <> coalesce(document->>'orderNumber','') or coalesce(task.data->>'workType','Both') <> work then
          raise exception 'Production must match its source task';
        end if;
        if work = 'Stitch' and task.data->>'productionBatchId' is distinct from document->>'productionBatchId' then raise exception 'Stitching batch must match source task'; end if;
        sources_total := sources_total + quantity;
        source_sizes := jsonb_set(source_sizes, array[task.data->>'size'], to_jsonb(coalesce((source_sizes->>(task.data->>'size'))::integer,0) + quantity));
        if quantity = (task.data->>'quantity')::integer then
          update public.tailor_floor_documents set data = data || '{"status":"completed"}', updated_at = now() where collection_name = 'priority_tasks' and document_id = task.document_id;
        else
          update public.tailor_floor_documents set data = data || jsonb_build_object('quantity', (data->>'quantity')::integer - quantity), updated_at = now() where collection_name = 'priority_tasks' and document_id = task.document_id;
        end if;
      end loop;
      if jsonb_array_length(sources) > 0 and (sources_total <> total or source_sizes <> document->'sizes') then raise exception 'Production sizes must match selected task pieces'; end if;
      if work = 'Stitch' then
        batch_id := document->>'productionBatchId';
        select * into batch from public.tailor_production_batches where id = batch_id for update;
        if not found or batch.work_type <> 'Cut' or batch.outfit_id <> product.id::text or batch.platform <> document->>'platform'
          or batch.order_number <> coalesce(document->>'orderNumber','') then raise exception 'Select the matching cutting batch before logging stitching'; end if;
      else
        batch_id := p_id;
        select * into fabric from public.fabrics where id::text = product."parentFabricId" and type = 'fabric' for update;
        if not found or coalesce(product."lengthRequiredPerOutfit",0) <= 0 then raise exception 'Set parent fabric and metres per outfit in Tailor Floor Setup first'; end if;
        fabric_amount := coalesce(nullif(document->>'actualFabricUsed','')::numeric, product."lengthRequiredPerOutfit" * total);
        if fabric_amount <= 0 then raise exception 'Fabric consumption must be positive'; end if;
        insert into public.tailor_production_batches(id, outfit_id, fabric_id, platform, order_number, cut_document_id, work_type, sizes,
          fabric_used, fabric_per_piece, fabric_rate, cutting_rate)
          values(batch_id, product.id::text, fabric.id::text, document->>'platform', coalesce(document->>'orderNumber',''), p_id, work,
            document->'sizes', fabric_amount, product."lengthRequiredPerOutfit", coalesce(nullif(fabric."actualCostPerMeter",0),fabric."costPerMeter",0), case when work = 'Cut' then rate else 0 end)
          returning * into batch;
        perform public.tailor_apply_stock('fabric:' || p_id, fabric.id::text, null, -fabric_amount, 'fabric_issue', p_id, p_actor,
          jsonb_build_object('batchId',batch_id,'plannedMetres',product."lengthRequiredPerOutfit" * total,'issuedMetres',fabric_amount,
            'usageBasis',case when nullif(document->>'actualFabricUsed','') is null then 'Recipe estimate' else 'Measured usage' end));
      end if;
      fabric_cpp := batch.fabric_used * batch.fabric_rate / (select sum(value::numeric) from jsonb_each_text(batch.sizes));
      labour_cpp := case when work = 'Stitch' then batch.cutting_rate + rate else rate end;
      document := document || jsonb_build_object('productionBatchId',batch_id,'productId',product.id::text,
        'costSnapshot',jsonb_build_object('fabricId',batch.fabric_id,'fabricUsed',batch.fabric_used,'fabricRate',batch.fabric_rate,
          'fabricCostPerPiece',fabric_cpp,'tailoringCostPerPiece',labour_cpp,'totalCostPerPiece',fabric_cpp + labour_cpp));
      if work <> 'Stitch' then
        insert into public.production_batches(id,"outfitId","outfitName","outfitImageUrl","fabricId","fabricName","fabricUsed","fabricCostPerMeter","fabricPerPiece",
          "actualFabricPerPiece",variance,"sizeBreakdown","totalPieces","receivedBreakdown","totalReceivedPieces","fabricCostPerPiece","stitchingCostPerPiece","stitchingCostTotal","totalCostPerPiece","tailorName",status,"createdAt",created_at,"updatedAt",notes,data)
          values('tf:' || batch_id,product.id::text,product.name,product."imageUrl",batch.fabric_id,fabric.name,batch.fabric_used,batch.fabric_rate,batch.fabric_per_piece,
            batch.fabric_used / total,batch.fabric_used / total - batch.fabric_per_piece,batch.sizes,total,'{}',0,fabric_cpp,labour_cpp,labour_cpp * total,fabric_cpp + labour_cpp,
            document->>'tailor','In Progress',now(),now(),now(),'Tailor Floor | ' || batch.platform || ' | ' || batch.order_number,jsonb_build_object('managedByTailorFloor',true,'floorBatchId',batch_id));
        insert into public.production_line(id,name,type,"outfitId","outfitName","imageUrl","fromBatch","batchId","fabricId","fabricName","fabricLength","fabricCost","fabricCostPerMeter","tailorName","tailorCost","totalCost","totalPieces","sizeBreakdown","currentStage","createdAt",created_at,"updatedAt",notes)
          values('tf:' || batch_id,product.name,'outfit',product.id::text,product.name,product."imageUrl",true,'tf:' || batch_id,batch.fabric_id,fabric.name,batch.fabric_used::text,
            (batch.fabric_used * batch.fabric_rate)::text,batch.fabric_rate::text,document->>'tailor',(labour_cpp * total)::text,(fabric_cpp + labour_cpp) * total,total,batch.sizes,
            'quality_check',now(),now(),now(),'Managed by Tailor Floor');
      else
        update public.production_line set "currentStage" = 'quality_check',"updatedAt" = now() where id = 'tf:' || batch_id;
      end if;
      if work = 'Cut' then
        for size_entry in select * from jsonb_each_text(document->'sizes') loop
          insert into public.tailor_floor_documents(collection_name,document_id,data)
            values('priority_tasks', 'stitch:' || p_id || ':' || size_entry.key, jsonb_build_object(
              'product',document->>'product','productId',product.id::text,'productionBatchId',batch_id,'size',size_entry.key,'quantity',size_entry.value::integer,
              'platform',document->>'platform','orderNumber',coalesce(document->>'orderNumber',''),'pieceRate',120,'workType','Stitch',
              'assignee','Any','priority','3','status','pending','createdBy','Cut workflow','createdAt',now(),'inventoryVersion',1));
        end loop;
      end if;
    end if;
    if document->>'qcStatus' = 'approved' and coalesce(previous->>'inventoryReceived','false') <> 'true' and document->>'workType' <> 'Cut' then
      select * into batch from public.tailor_production_batches where id = document->>'productionBatchId' for update;
      if not found then raise exception 'Production batch not found'; end if;
      if batch.work_type = 'Cut' and not exists(select 1 from public.tailor_floor_documents where collection_name = 'ledger'
        and document_id = batch.cut_document_id and data->>'qcStatus' = 'approved') then raise exception 'Approve the cutting proof before stitched QC'; end if;
      floor_order_id := null;
      if document->>'platform' = 'Myntra' then
        floor_order_id := public.tailor_myntra_order(document->>'orderNumber');
      else
        select id::text into floor_order_id from public.production_orders where
          regexp_replace(trim("orderNumber"),'^#','') = regexp_replace(trim(coalesce(document->>'orderNumber','')),'^#','')
          and case when document->>'platform' = 'Amazon' then platform = 'Amazon' else platform = 'Shopify' end limit 1;
      end if;
      for size_entry in select * from jsonb_each_text(document->'sizes') order by key loop
        quantity := size_entry.value::integer;
        if coalesce((batch.received_sizes->>size_entry.key)::integer,0) + quantity > coalesce((batch.sizes->>size_entry.key)::integer,0) then raise exception 'QC quantity exceeds cutting batch for size %',size_entry.key; end if;
        perform public.tailor_apply_stock('receive:' || p_id || ':' || size_entry.key,batch.outfit_id,size_entry.key,quantity,'qc_receipt',p_id,p_actor,
          jsonb_build_object('batchId',batch.id,'orderId',floor_order_id,'costSnapshot',document->'costSnapshot'));
        batch.received_sizes := jsonb_set(batch.received_sizes,array[size_entry.key],to_jsonb(coalesce((batch.received_sizes->>size_entry.key)::integer,0) + quantity));
        if document->>'platform' = 'Myntra' then
          perform public.tailor_apply_stock('myntra-dispatch:' || p_id || ':' || size_entry.key,batch.outfit_id,size_entry.key,-quantity,'assumed_dispatch',floor_order_id,p_actor,
            jsonb_build_object('basis','Assumed dispatched at QC','documentId',p_id));
          insert into public.tailor_order_reservations(order_id,product_id,size,quantity,dispatched_quantity) values(floor_order_id,batch.outfit_id,size_entry.key,quantity,quantity)
            on conflict(order_id,product_id,size) do update set quantity = tailor_order_reservations.quantity + excluded.quantity, dispatched_quantity = tailor_order_reservations.dispatched_quantity + excluded.dispatched_quantity;
        end if;
      end loop;
      update public.tailor_production_batches set received_sizes = batch.received_sizes where id = batch.id;
      cost := (document->'costSnapshot'->>'totalCostPerPiece')::numeric;
      select sum(quantity_delta * (metadata->'costSnapshot'->>'totalCostPerPiece')::numeric) / sum(quantity_delta),
        sum(quantity_delta * (metadata->'costSnapshot'->>'tailoringCostPerPiece')::numeric) / sum(quantity_delta)
        into mirror_cost,mirror_labour from public.tailor_stock_events where event_type = 'qc_receipt' and metadata->>'batchId' = batch.id;
      update public.production_batches set "receivedBreakdown" = batch.received_sizes,
        "totalReceivedPieces" = (select coalesce(sum(value::integer),0) from jsonb_each_text(batch.received_sizes)),
        status = case when batch.received_sizes = batch.sizes then 'Completed' else 'In Progress' end,
        "receivedDate" = now(),"updatedAt" = now(),"totalCostPerPiece" = mirror_cost,
        "stitchingCostPerPiece" = mirror_labour
        where id = 'tf:' || batch.id;
      update public.production_line set "currentStage" = case when batch.received_sizes = batch.sizes then 'ready_to_sell' else 'quality_check' end,
        "readyToSellAt" = case when batch.received_sizes = batch.sizes then now() else null end,
        "totalCost" = mirror_cost * "totalPieces", "updatedAt" = now() where id = 'tf:' || batch.id;
      update public.fabrics set "productionCostPerPiece" = cost where id::text = batch.outfit_id;
      document := document || jsonb_build_object('inventoryReceived',true,'dispatchBasis',case when document->>'platform' = 'Myntra' then 'Assumed dispatched at QC' else 'Awaiting confirmed dispatch' end);
      if floor_order_id is not null then
        perform public.tailor_record_order_cost(floor_order_id,(document->>'totalPieces')::integer,cost);
        select * into order_row from public.production_orders where id::text = floor_order_id for update;
        if document->>'platform' = 'Myntra' then
          perform public.tailor_refresh_myntra_items(floor_order_id);
          update public.tailor_order_links set state = 'dispatched',dispatch_basis = 'Assumed dispatched at QC' where tailor_order_links.order_id = floor_order_id;
          update public.production_orders set "outfitName" = coalesce("outfitName",document->>'product'),"outfitId" = coalesce("outfitId",batch.outfit_id),
            status = 'Order Shipped (Completed)', "stockDeductedAt" = now(),"updatedAt" = now(),
            data = coalesce(production_orders.data,'{}') || jsonb_build_object('dispatchBasis','Assumed dispatched at QC','saleValuePending',true)
            where id = order_row.id;
        end if;
      end if;
    end if;
  end if;
  if p_collection = 'ledger' and document->>'inventoryVersion' = '1' and document->>'type' = 'production' and document->>'workType' = 'Cut' and previous is not null then
    update public.production_line set "currentStage" = case when document->>'qcStatus' = 'approved' then 'stitching' when document->>'qcStatus' = 'rejected' then 'on_hold' else "currentStage" end,
      "updatedAt" = now() where id = 'tf:' || (document->>'productionBatchId');
  end if;
  insert into public.tailor_floor_documents(collection_name,document_id,data) values(p_collection,p_id,document)
    on conflict(collection_name,document_id) do update set data = excluded.data,updated_at = now();
  return document || jsonb_build_object('id',p_id);
end;
$$;

create or replace function public.tailor_guard_document_delete() returns trigger language plpgsql as $$
begin
  if old.collection_name = 'ledger' and old.data->>'inventoryVersion' = '1' and old.data->>'type' = 'production' then
    raise exception 'Inventory-linked production cannot be deleted; retain its audit history';
  end if;
  return old;
end;
$$;
drop trigger if exists tailor_inventory_delete_guard on public.tailor_floor_documents;
create trigger tailor_inventory_delete_guard before delete on public.tailor_floor_documents for each row execute function public.tailor_guard_document_delete();

create or replace function public.tailor_guard_production_mirror() returns trigger language plpgsql as $$
begin
  if old.id like 'tf:%' and current_user not in ('postgres','service_role') then raise exception 'This production record is managed by Tailor Floor'; end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
drop trigger if exists tailor_mirror_guard on public.production_batches;
create trigger tailor_mirror_guard before update or delete on public.production_batches for each row execute function public.tailor_guard_production_mirror();
drop trigger if exists tailor_mirror_guard on public.production_line;
create trigger tailor_mirror_guard before update or delete on public.production_line for each row execute function public.tailor_guard_production_mirror();

create or replace function public.tailor_dispatch_order(p_order_id text,p_request_id text,p_lines jsonb,p_actor text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  order_row public.production_orders;
  link public.tailor_order_links;
  line jsonb;
  reservation public.tailor_order_reservations;
  amount integer;
  complete boolean;
begin
  select * into order_row from public.production_orders where id::text = p_order_id for update;
  select * into link from public.tailor_order_links where order_id = p_order_id for update;
  if not found or link.state in ('legacy','cancelled') or order_row.status = 'Cancelled' then raise exception 'Order is not available for dispatch'; end if;
  if exists(select 1 from public.tailor_stock_events where event_key like 'confirmed:' || p_request_id || ':%') then return jsonb_build_object('state',link.state); end if;
  if jsonb_array_length(p_lines) = 0 then raise exception 'Select quantities to dispatch'; end if;
  for line in select value from jsonb_array_elements(p_lines) loop
    amount := (line->>'quantity')::integer;
    select * into reservation from public.tailor_order_reservations where order_id = p_order_id and product_id = line->>'productId' and size = line->>'size' for update;
    if not found or amount <= 0 or amount > reservation.quantity - reservation.dispatched_quantity then raise exception 'Dispatch exceeds remaining order quantity'; end if;
    perform public.tailor_apply_stock('confirmed:' || p_request_id || ':' || reservation.product_id || ':' || reservation.size,reservation.product_id,reservation.size,-amount,'dispatch',p_order_id,p_actor);
    update public.tailor_order_reservations set dispatched_quantity = dispatched_quantity + amount where order_id = p_order_id and product_id = reservation.product_id and size = reservation.size;
  end loop;
  complete := not exists(select 1 from public.tailor_order_reservations where order_id = p_order_id and dispatched_quantity < quantity);
  update public.tailor_order_links set state = case when complete then 'dispatched' else 'reserved' end,dispatch_basis = 'Manual confirmed dispatch' where order_id = p_order_id;
  update public.production_orders set status = case when complete then 'Order Shipped (Completed)' else 'Ready to Ship' end,
    "stockDeductedAt" = case when complete then now() else null end,"updatedAt" = now() where id = order_row.id;
  return jsonb_build_object('state',case when complete then 'dispatched' else 'partially_dispatched' end);
end;
$$;

create or replace function public.tailor_manual_dispatch(
  p_request_id text, p_order_number text, p_product_id text, p_size text, p_quantity integer, p_actor text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  manual_order_id text;
  product public.fabrics;
  order_row public.production_orders;
  piece_cost numeric;
begin
  if nullif(trim(p_order_number),'') is null or p_quantity <= 0 or p_size not in ('XXS','XS','S','M','L','XL','XXL') then raise exception 'Order number, size and positive quantity are required'; end if;
  perform pg_advisory_xact_lock(hashtextextended('manual:' || p_request_id,0));
  select reference_id into manual_order_id from public.tailor_stock_events where event_key = 'manual:' || p_request_id;
  if found then return jsonb_build_object('orderId',manual_order_id); end if;
  manual_order_id := public.tailor_myntra_order(p_order_number);
  select * into product from public.fabrics where id::text = p_product_id and type = 'outfit';
  if not found then raise exception 'Outfit not found'; end if;
  piece_cost := coalesce(product."productionCostPerPiece",0);
  select * into order_row from public.production_orders where id::text = manual_order_id for update;
  perform public.tailor_apply_stock('manual:' || p_request_id,p_product_id,p_size,-p_quantity,'manual_dispatch',manual_order_id,p_actor,jsonb_build_object('basis','Manual finished-stock dispatch'));
  insert into public.tailor_order_reservations(order_id,product_id,size,quantity,dispatched_quantity) values(manual_order_id,p_product_id,p_size,p_quantity,p_quantity)
    on conflict(order_id,product_id,size) do update set quantity = tailor_order_reservations.quantity + excluded.quantity, dispatched_quantity = tailor_order_reservations.dispatched_quantity + excluded.dispatched_quantity;
  update public.tailor_order_links set state = 'dispatched',dispatch_basis = 'Manual finished-stock dispatch' where order_id = manual_order_id;
  perform public.tailor_record_order_cost(manual_order_id,p_quantity,piece_cost);
  perform public.tailor_refresh_myntra_items(manual_order_id);
  update public.production_orders set "outfitName" = coalesce("outfitName",product.name),"outfitId" = coalesce("outfitId",p_product_id),status = 'Order Shipped (Completed)',
    "stockDeductedAt" = now(),"updatedAt" = now(), data = coalesce(data,'{}') || jsonb_build_object('dispatchBasis','Manual finished-stock dispatch','saleValuePending',true)
    where id = order_row.id;
  return jsonb_build_object('orderId',manual_order_id);
end;
$$;

revoke all on function public.tailor_myntra_order(text),public.tailor_record_order_cost(text,integer,numeric),public.tailor_refresh_myntra_items(text) from public,anon,authenticated;
grant execute on function public.tailor_myntra_order(text),public.tailor_record_order_cost(text,integer,numeric),public.tailor_refresh_myntra_items(text) to service_role;

create or replace function public.tailor_reverse_dispatch(p_event_key text,p_actor text,p_reason text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  stock_event public.tailor_stock_events;
  product public.fabrics;
  sold_unit record;
  order_row public.production_orders;
begin
  if nullif(trim(p_reason),'') is null then raise exception 'A correction reason is required'; end if;
  select * into stock_event from public.tailor_stock_events where event_key = p_event_key;
  if not found or stock_event.event_type not in ('dispatch','assumed_dispatch','manual_dispatch') then raise exception 'Dispatch event not found'; end if;
  select * into order_row from public.production_orders where id::text = stock_event.reference_id for update;
  select * into product from public.fabrics where id::text = stock_event.product_id for update;
  if exists(select 1 from public.tailor_stock_events where event_key = 'reverse:' || p_event_key) then return jsonb_build_object('reversed',true); end if;
  for sold_unit in select unit.* from public.inventory_units unit join public.inventory_events event on event.inventory_unit_id = unit.id
    where event.metadata->>'stockEvent' = p_event_key and event.event_type = 'sold' for update of unit
  loop
    if sold_unit.status <> 'sold' or sold_unit.current_quantity <> 0 then raise exception 'A dispatched barcode has already moved; reconcile its return before correcting dispatch'; end if;
    update public.inventory_units set status = 'available', current_quantity = 1, sold_at = null where id = sold_unit.id;
    insert into public.inventory_events(inventory_unit_id,event_type,to_location_type,quantity_delta,reference_type,reference_id,performed_by,reason,metadata)
      values(sold_unit.id,'received','online',1,'dispatch_correction',stock_event.reference_id,p_actor,p_reason,jsonb_build_object('aggregateSynced',true,'reversalOf',p_event_key));
  end loop;
  update public.fabrics set "stockBreakdown" = jsonb_set(coalesce("stockBreakdown",'{}'),array[stock_event.size],
    to_jsonb(coalesce(("stockBreakdown"->>stock_event.size)::numeric,0) - stock_event.quantity_delta)),"updatedAt" = now() where id = product.id;
  insert into public.tailor_stock_events(event_key,product_id,size,quantity_delta,event_type,reference_id,performed_by,metadata)
    values('reverse:' || p_event_key,stock_event.product_id,stock_event.size,-stock_event.quantity_delta,'dispatch_correction',stock_event.reference_id,p_actor,jsonb_build_object('reason',p_reason,'reversalOf',p_event_key));
  update public.tailor_order_reservations set dispatched_quantity = greatest(0,dispatched_quantity + stock_event.quantity_delta::integer)
    where order_id = stock_event.reference_id and product_id = stock_event.product_id and size = stock_event.size;
  update public.tailor_order_links set state = 'reserved',dispatch_basis = 'Dispatch reversed manually' where order_id = stock_event.reference_id;
  update public.production_orders set status = 'Ready to Ship',"stockDeductedAt" = null,"updatedAt" = now(),data = coalesce(data,'{}') || jsonb_build_object('dispatchBasis','Dispatch reversed manually') where id = order_row.id;
  return jsonb_build_object('reversed',true);
end;
$$;

alter table public.tailor_inventory_settings enable row level security;
alter table public.tailor_production_batches enable row level security;
alter table public.tailor_stock_events enable row level security;
alter table public.tailor_order_links enable row level security;
alter table public.tailor_order_reservations enable row level security;
revoke all on public.tailor_inventory_settings,public.tailor_production_batches,public.tailor_stock_events,public.tailor_order_links,public.tailor_order_reservations from anon, authenticated;
grant all on public.tailor_inventory_settings,public.tailor_production_batches,public.tailor_stock_events,public.tailor_order_links,public.tailor_order_reservations to service_role;
revoke all on function public.tailor_apply_stock(text,text,text,numeric,text,text,text,jsonb), public.tailor_sync_order(text,jsonb,boolean,text,boolean), public.tailor_write_document(text,text,jsonb,boolean,text) from public,anon,authenticated;
grant execute on function public.tailor_apply_stock(text,text,text,numeric,text,text,text,jsonb), public.tailor_sync_order(text,jsonb,boolean,text,boolean), public.tailor_write_document(text,text,jsonb,boolean,text) to service_role;
revoke all on function public.tailor_manual_dispatch(text,text,text,text,integer,text), public.tailor_reverse_dispatch(text,text,text) from public,anon,authenticated;
grant execute on function public.tailor_manual_dispatch(text,text,text,text,integer,text), public.tailor_reverse_dispatch(text,text,text) to service_role;
revoke all on function public.tailor_dispatch_order(text,text,jsonb,text) from public,anon,authenticated;
grant execute on function public.tailor_dispatch_order(text,text,jsonb,text) to service_role;
notify pgrst, 'reload schema';