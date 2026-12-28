begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';
lock table public.purchase_invoices, public.fc_fabrics, public.inventory_units, public.inventory_events, public.inventory_operations in share row exclusive mode;

do $reconciliation$
declare
  operation_id uuid := '47b8fa12-2f39-4be1-a810-000000001214';
  actor text := 'Adwait (bill reconciliation via assistant)';
  invoice_1214 public.purchase_invoices%rowtype;
  invoice_1215 public.purchase_invoices%rowtype;
  product public.fc_fabrics%rowtype;
  unit public.inventory_units%rowtype;
  entry jsonb;
  labels jsonb;
  before_products jsonb;
  before_units jsonb;
  before_stock text;
  after_stock text;
  changed_ids text[];
  count_labels integer;
  count_pieces numeric;
  sum_cost numeric;
  sum_metres numeric;
  vendor_name text;
  plan jsonb := $bill_products$[
    {"id":"9fae887b-103e-45b8-bb00-9b249953ee40","name":"Maheshwari dupatta","type":"Dupatta","cost":1500},
    {"id":"5c5e9d1c-b0a6-4e95-9614-316d9d3ec373","name":"Maheshwari dupatta","type":"Dupatta","cost":1500},
    {"id":"b80e3377-44d3-4f03-88ae-9d4757a8a1ae","name":"Maheshwari dupatta 1","type":"Dupatta","cost":1500},
    {"id":"afbcaa58-7de8-4a0e-9c0f-a129f4cddad6","name":"Maheshwari dupatta 2","type":"Dupatta","cost":1500},
    {"id":"c38289e2-2844-4fcf-8c08-ad006b4b354e","name":"Maheshwari dupatta 4","type":"Dupatta","cost":1500},
    {"id":"0f4fe9b7-a9e8-4518-acdd-30c6d6bf5f2c","name":"Maheshwari dupatta 5","type":"Dupatta","cost":1500},
    {"id":"3ef3795c-e7d7-45a8-ad9a-fca3405f7306","name":"Chanderi kurta set 1","type":"Kurta Set","cost":1200},
    {"id":"2d679161-f92c-4171-8ba8-1ad18a02dfd0","name":"Chanderi kurta set","type":"Kurta Set","cost":1200},
    {"id":"56c8026f-1154-4274-bda4-b940c71d9c9c","name":"Chanderi KUrta set","type":"Kurta Set","cost":1200},
    {"id":"0d46ea61-6cd6-4d1f-9660-2de589d1cebc","name":"Maheshwari kurta set 1","type":"Kurta Set","cost":2250},
    {"id":"d9ac2e7f-d289-4a78-92e7-3758c8c09edd","name":"Maheshwari kurta set 2","type":"Kurta Set","cost":2250},
    {"id":"dfd24d72-7e00-4a40-a79a-9490aa6f856b","name":"Maheshwari kurta set 3","type":"Kurta Set","cost":2250},
    {"id":"dbdabe4d-3311-467d-8d7c-32442e33dc72","name":"Maheshwari set 1","type":"Suit Set","cost":1750},
    {"id":"e793c9c2-3803-40a8-b12e-e811348b6ce7","name":"Maheshwari suit set 2","type":"Suit Set","cost":1750},
    {"id":"01292720-8d68-471f-a1c2-7f72087924b8","name":"Maheshwari suit set 3","type":"Suit Set","cost":1750},
    {"id":"d5ffffd2-3e0d-4e48-934e-c6154bd3b940","name":"Maheshwari suit set 4","type":"Suit Set","cost":1750},
    {"id":"5cde175d-3a37-4799-a74b-2e959d144fa2","name":"Ikkat dupatta 1","type":"Dupatta","cost":3500},
    {"id":"550cf06d-2879-458a-b01e-fff0dea46663","name":"Raw silk ikkat duppatta","type":"Dupatta","cost":3500},
    {"id":"ad4c889b-0589-4053-980d-337f4fa8118d","name":"Raw silk ikkat duppatta","type":"Dupatta","cost":3500},
    {"id":"81eeea75-7a9a-4f70-a8cc-c0a745fb1572","name":"Raw silk ikkat dupatta","type":"Dupatta","cost":3500}
  ]$bill_products$::jsonb;
begin
  if exists(select 1 from public.inventory_operations where id=operation_id and request->>'action'='reconcile_shobhna_bill_photos_v1') then return; end if;
  if exists(select 1 from public.inventory_operations where id=operation_id) then raise exception 'Operation ID already used'; end if;
  select * into strict invoice_1214 from public.purchase_invoices where id='984afa80-f8d6-407e-834d-02726bbfb87e' and code='SB 1214' and amount_ex_gst=73950 and gst_rate=5 and gst_enabled;
  select * into strict invoice_1215 from public.purchase_invoices where id='6fe5a0a8-1f0e-4873-8d25-5de72e14b251' and code='SB 1215' and amount_ex_gst=97550 and gst_rate=5 and gst_enabled;
  if invoice_1214.vendor_id is distinct from invoice_1215.vendor_id then raise exception 'Invoice vendors differ'; end if;
  select name into strict vendor_name from public.vendors where id=invoice_1214.vendor_id;
  select count(*),sum(unit_cost*original_quantity) into count_labels,sum_cost from public.inventory_units where purchase_invoice_id=invoice_1214.id;
  if count_labels<>30 or sum_cost is distinct from 34650 then raise exception 'SB 1214 changed since review'; end if;
  select count(*),sum(unit_cost*original_quantity) into count_labels,sum_cost from public.inventory_units where purchase_invoice_id=invoice_1215.id;
  if count_labels<>36 or sum_cost is distinct from 97250 then raise exception 'SB 1215 changed since review'; end if;
  select array_agg(value->>'id') into changed_ids from jsonb_array_elements(plan);
  changed_ids := changed_ids || array['5b4e9499-1d43-400c-8eff-55bcb0fd3922','ca838d0e-fe2e-40be-97a8-d0e3abf6e1ba'];
  select jsonb_agg(to_jsonb(branch) order by id) into before_products from public.fc_fabrics branch where id::text=any(changed_ids);
  select jsonb_agg(to_jsonb(stock) order by id) into before_units from public.inventory_units stock where product_id=any(changed_ids) or barcode in ('POSH-U-B548C53568E6468596582ABF83877891','POSH-U-251BA38EED2B47BEBE32A7DF5EFA2124');
  select md5(coalesce(jsonb_agg(jsonb_build_array(id,store_id,data-'invoiceId'-'invoiceCode'-'vendorName'-'costPrice') order by id)::text,'')) into before_stock from public.fc_fabrics;

  for entry in select value from jsonb_array_elements(plan) loop
    select * into strict product from public.fc_fabrics where id::text=entry->>'id' and store_id='br';
    if product.data->>'name' is distinct from entry->>'name' or product.data->>'itemType' is distinct from entry->>'type'
      or (product.data->>'quantity')::numeric is distinct from 1 or coalesce((product.data->>'stockMeters')::numeric,0)<>0
      or (product.data->>'costPrice')::numeric is distinct from (entry->>'cost')::numeric
      or nullif(product.data->>'sourceFabricId','') is not null
      or (nullif(product.data->>'invoiceId','') is not null and product.data->>'invoiceId'<>invoice_1214.id::text)
      or (nullif(product.data->>'invoiceCode','') is not null and product.data->>'invoiceCode'<>'SB 1214') then
      raise exception 'Product % changed since bill review',entry->>'id';
    end if;
    select count(*) into count_labels from public.inventory_units where product_id=product.id::text;
    if count_labels=0 then
      labels := public.register_inventory_labels(jsonb_build_array(jsonb_build_object('productId',product.id,'barcode','POSH-U-'||upper(replace(gen_random_uuid()::text,'-','')),
        'itemName',product.data->>'name','sku',product.data->>'sku','unitType','accessory','originalQuantity',1,'unitOfMeasure','piece','locationType','br','locationName','br')),actor);
    elsif count_labels<>1 then raise exception 'Unexpected labels for product %',product.id;
    end if;
    select * into strict unit from public.inventory_units where product_id=product.id::text;
    if unit.purchase_invoice_id is not null or unit.location_type<>'br' or unit.unit_of_measure<>'piece' or unit.unit_type not in ('accessory','outfit','other')
      or unit.current_quantity<>1 or unit.original_quantity<>1 or unit.status not in ('available','back_room','on_rack') or unit.unit_cost is not null then
      raise exception 'Stock label changed for %',product.id;
    end if;
    update public.inventory_units set purchase_invoice_id=invoice_1214.id,unit_cost=(entry->>'cost')::numeric,cost_status='set',updated_at=now(),
      metadata=coalesce(metadata,'{}')||jsonb_build_object('costSetBy',actor,'costSetAt',now(),'billReconciliationId',operation_id,'billEvidence','User-supplied SB 1214 photograph, 16 Oct 2026') where id=unit.id;
    update public.fc_fabrics set data=data||jsonb_build_object('invoiceId',invoice_1214.id,'invoiceCode','SB 1214','vendorName',vendor_name) where id=product.id;
  end loop;

  for entry in select value from jsonb_array_elements('[{"id":"5b4e9499-1d43-400c-8eff-55bcb0fd3922","barcode":"POSH-U-82E7B575FA3244B3BEBBFD342CF94557","name":"Chanderi Embroidery set 2"},{"id":"ca838d0e-fe2e-40be-97a8-d0e3abf6e1ba","barcode":"POSH-U-CC794F5CF69B470AA33DA525C6593646","name":"Chanderi Embroidery set 3"}]'::jsonb) loop
    select * into strict product from public.fc_fabrics where id::text=entry->>'id' and store_id='br';
    select * into strict unit from public.inventory_units where barcode=entry->>'barcode';
    if product.data->>'name' is distinct from entry->>'name' or product.data->>'itemType'<>'Suit Set' or (product.data->>'quantity')::numeric<>1
      or ((product.data->>'costPrice')::numeric is not null and (product.data->>'costPrice')::numeric not in (1450,1600))
      or unit.product_id<>product.id::text or unit.purchase_invoice_id is distinct from invoice_1215.id or unit.unit_cost is distinct from 1450
      or unit.unit_of_measure<>'piece' or unit.current_quantity<>1 or unit.original_quantity<>1 or unit.status<>'available' then
      raise exception 'Chanderi cost record changed since review';
    end if;
    update public.inventory_units set unit_cost=1600,cost_status='set',updated_at=now(),metadata=coalesce(metadata,'{}')||jsonb_build_object('costSetBy',actor,'costSetAt',now(),'billReconciliationId',operation_id,'previousUnitCost',1450,'billEvidence','SB 1215 line I: 3 x 1600 = 4800') where id=unit.id;
    update public.fc_fabrics set data=data||jsonb_build_object('costPrice',1600) where id=product.id;
  end loop;

  for entry in select value from jsonb_array_elements('[{"barcode":"POSH-U-B548C53568E6468596582ABF83877891","productId":"f1a45724-ef38-4eaa-ac43-693b1cc61f49","quantity":1,"cost":550,"reason":"Kaftaan is not a line on SB 1214; stock preserved"},{"barcode":"POSH-U-251BA38EED2B47BEBE32A7DF5EFA2124","productId":"aebc7b92-2ae3-4af8-a34f-661e8e021bdd","quantity":2.5,"cost":200,"reason":"Newest unattached Blue malai label exceeds billed 75m and catalogue 5m; invoice association removed, stock preserved pending physical review"}]'::jsonb) loop
    select * into strict unit from public.inventory_units where barcode=entry->>'barcode';
    if unit.product_id is distinct from entry->>'productId' or unit.purchase_invoice_id is distinct from invoice_1214.id
      or unit.unit_cost is distinct from (entry->>'cost')::numeric or unit.current_quantity is distinct from (entry->>'quantity')::numeric
      or unit.original_quantity is distinct from (entry->>'quantity')::numeric or unit.status<>'available' then raise exception 'Unlink candidate changed since review'; end if;
    if unit.unit_of_measure='m' and (coalesce((unit.metadata->>'labelAttached')::boolean,true) or exists(select 1 from public.inventory_events where inventory_unit_id=unit.id and event_type<>'created')) then
      raise exception 'Blue malai label has movement or attachment history';
    end if;
    update public.inventory_units set purchase_invoice_id=null,unit_cost=null,cost_status='none',updated_at=now(),
      metadata=coalesce(metadata,'{}')||jsonb_build_object('billReconciliationId',operation_id,'invoiceUnlinkedBy',actor,'invoiceUnlinkedAt',now(),'previousInvoiceId',invoice_1214.id,'previousUnitCost',unit.unit_cost,'invoiceUnlinkReason',entry->>'reason') where id=unit.id;
  end loop;

  select count(*),sum(unit_cost*original_quantity),sum(original_quantity) filter(where unit_of_measure='piece'),sum(original_quantity) filter(where unit_of_measure='m')
    into count_labels,sum_cost,count_pieces,sum_metres from public.inventory_units where purchase_invoice_id=invoice_1214.id;
  if count_labels<>48 or sum_cost is distinct from 73950 or count_pieces is distinct from 31 or sum_metres is distinct from 75 then raise exception 'SB 1214 final totals do not match photographed bill'; end if;
  select count(*),sum(unit_cost*original_quantity),sum(original_quantity) into count_labels,sum_cost,count_pieces from public.inventory_units where purchase_invoice_id=invoice_1215.id;
  if count_labels<>36 or sum_cost is distinct from 97550 or count_pieces is distinct from 36 then raise exception 'SB 1215 final totals do not match photographed bill'; end if;
  select md5(coalesce(jsonb_agg(jsonb_build_array(id,store_id,data-'invoiceId'-'invoiceCode'-'vendorName'-'costPrice') order by id)::text,'')) into after_stock from public.fc_fabrics;
  if before_stock is distinct from after_stock then raise exception 'Unexpected catalogue or stock change'; end if;
  insert into public.inventory_operations(id,request,result,performed_by) values(operation_id,
    jsonb_build_object('action','reconcile_shobhna_bill_photos_v1','source','User-supplied photographs of Shobhna bills 1214 and 1215 dated 16 Oct 2026','products1214',plan,'preservePhysicalStock',true,'beforeProducts',before_products,'beforeUnits',before_units),
    jsonb_build_object('invoice1214Cost',73950,'invoice1214Pieces',31,'invoice1214Metres',75,'invoice1215Cost',97550,'invoice1215Pieces',36,'labelsCreated',13,'physicalStockChanged',false,
      'afterProducts',(select jsonb_agg(to_jsonb(branch) order by id) from public.fc_fabrics branch where id::text=any(changed_ids)),
      'afterUnits',(select jsonb_agg(to_jsonb(stock) order by id) from public.inventory_units stock where product_id=any(changed_ids) or barcode in ('POSH-U-B548C53568E6468596582ABF83877891','POSH-U-251BA38EED2B47BEBE32A7DF5EFA2124'))),actor);
end;
$reconciliation$;

select id,result-'afterProducts'-'afterUnits' as summary from public.inventory_operations where id='47b8fa12-2f39-4be1-a810-000000001214';
commit;