begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

alter table public.vendors add column if not exists is_internal boolean not null default false;
alter table public.vendors add column if not exists internal_store text check (internal_store in ('fc','br'));
alter table public.vendors add column if not exists "isActive" boolean not null default true;
alter table public.vendors add column if not exists data jsonb not null default '{}';
alter table public.vendors add column if not exists created_at timestamptz not null default now();
alter table public.purchase_invoices add column if not exists internal_transfer_id uuid;
alter table public.purchase_invoices add column if not exists internal_transfer_from text check (internal_transfer_from in ('fc','br'));
alter table public.purchase_invoices add column if not exists internal_transfer_to text check (internal_transfer_to in ('fc','br'));
alter table public.purchase_invoice_payments add column if not exists bank_previous_is_internal_transfer boolean;
alter table public.bank_transactions add column if not exists is_internal_transfer boolean not null default false;
alter table public.inventory_units add column if not exists interstore_invoice_id uuid references public.purchase_invoices(id);
create table if not exists public.interstore_invoice_lines (
  invoice_id uuid not null references public.purchase_invoices(id) on delete restrict,
  inventory_unit_id uuid not null references public.inventory_units(id) on delete restrict,
  barcode text not null,
  item_name text not null,
  product_id text not null,
  unit_type text not null,
  size text,
  quantity numeric(12,3) not null check (quantity>0),
  unit_cost numeric(12,2) check (unit_cost>=0),
  cost_status text not null check (cost_status in ('set','pending')),
  created_at timestamptz not null default now(),
  primary key(invoice_id,inventory_unit_id)
);
alter table public.interstore_invoice_lines enable row level security;
revoke all on public.interstore_invoice_lines from public,anon,authenticated;
grant all on public.interstore_invoice_lines to service_role;
create unique index if not exists purchase_invoices_internal_transfer_key on public.purchase_invoices(internal_transfer_id) where internal_transfer_id is not null;
create index if not exists inventory_units_interstore_invoice_idx on public.inventory_units(interstore_invoice_id) where interstore_invoice_id is not null;

update public.vendors set is_internal=true,internal_store='fc' where upper(coalesce(short_code,''))='POFC';
do $$
begin
  if exists(select 1 from public.vendors where upper(coalesce(short_code,''))='BR' and lower(coalesce(name,'')) not like '%poshakh br%') then
    raise exception 'Vendor code BR is already assigned to a non-Poshakh vendor; resolve it before enabling inter-store payables';
  end if;
  if not exists(select 1 from public.vendors where upper(coalesce(short_code,''))='POFC') then
    insert into public.vendors(id,name,short_code,is_internal,internal_store,"isActive",created_at,data)
      values('internal-poshakh-fc','Poshakh FC','POFC',true,'fc',true,now(),jsonb_build_object('isInternal',true,'storeId','fc'));
  end if;
  if not exists(select 1 from public.vendors where upper(coalesce(short_code,''))='BR') then
    insert into public.vendors(id,name,short_code,is_internal,internal_store,"isActive",created_at,data)
      values('internal-poshakh-br','Poshakh BR','BR',true,'br',true,now(),jsonb_build_object('isInternal',true,'storeId','br'));
  else
    update public.vendors set is_internal=true,internal_store='br' where upper(short_code)='BR';
  end if;
end;
$$;

create or replace function public.sync_interstore_invoice_total()
returns trigger language plpgsql security definer set search_path=public as $$
declare target_invoice_id uuid;
begin
  for target_invoice_id in
    select distinct linked_id from (
      select old.interstore_invoice_id linked_id union all select new.interstore_invoice_id
      union all select line.invoice_id from public.interstore_invoice_lines line where line.inventory_unit_id=new.id
    ) linked where linked_id is not null and exists(select 1 from public.purchase_invoices where purchase_invoices.id=linked_id and internal_transfer_id is not null)
  loop
    update public.interstore_invoice_lines set unit_cost=case when new.cost_status='set' then new.unit_cost else null end,cost_status=case when new.cost_status='set' then 'set' else 'pending' end
      where inventory_unit_id=new.id and invoice_id=target_invoice_id
        and (unit_cost is distinct from case when new.cost_status='set' then new.unit_cost else null end
          or cost_status is distinct from case when new.cost_status='set' then 'set' else 'pending' end);
    update public.purchase_invoices invoice set amount_ex_gst=coalesce((
      select round(sum(line.unit_cost*line.quantity),2)
      from public.interstore_invoice_lines line where line.invoice_id=target_invoice_id and line.cost_status='set'
    ),0),updated_at=now() where invoice.id=target_invoice_id;
  end loop;
  return new;
end;
$$;
revoke all on function public.sync_interstore_invoice_total() from public,anon,authenticated;
drop trigger if exists sync_interstore_invoice_total on public.inventory_units;
create trigger sync_interstore_invoice_total after update of interstore_invoice_id,unit_cost,cost_status,original_quantity on public.inventory_units
for each row execute function public.sync_interstore_invoice_total();

create or replace function public.record_interstore_transfer_receipt(p_transfer_id uuid,p_unit_id uuid,p_actor text)
returns uuid language plpgsql security definer set search_path=public as $$
declare
  unit public.inventory_units%rowtype;
  transfer public.inventory_events%rowtype;
  vendor public.vendors%rowtype;
  invoice public.purchase_invoices%rowtype;
  invoice_no text;
begin
  select * into unit from public.inventory_units where id=p_unit_id for update;
  if not found then raise exception 'Received stock unit was not found'; end if;
  select * into transfer from public.inventory_events where inventory_unit_id=unit.id and event_type='transfer_out'
    and reference_type='inventory_operation' and reference_id=p_transfer_id::text order by occurred_at desc,id desc limit 1;
  if not found then raise exception 'Original stock transfer was not found'; end if;
  if transfer.from_location_type not in ('fc','br') or unit.location_type not in ('fc','br') or transfer.from_location_type=unit.location_type then
    return null;
  end if;
  select * into vendor from public.vendors where internal_store=transfer.from_location_type and is_internal=true and "isActive" is distinct from false limit 1 for update;
  if not found or nullif(vendor.short_code,'') is null then raise exception 'Set up the internal vendor for % before receiving inter-store stock',case when transfer.from_location_type='fc' then 'Poshakh FC (POFC)' else 'Poshakh BR (BR)' end; end if;
  select * into invoice from public.purchase_invoices where internal_transfer_id=p_transfer_id for update;
  if not found then
    invoice_no:='X-'||left(replace(p_transfer_id::text,'-',''),24);
    insert into public.purchase_invoices(vendor_id,invoice_no,code,invoice_date,received_at,amount_ex_gst,gst_enabled,gst_rate,payment_type,credit_days,status,notes,created_by,internal_transfer_id,internal_transfer_from,internal_transfer_to)
      values(vendor.id,invoice_no,upper(vendor.short_code)||' '||invoice_no,current_date,unit.location_type,0,false,0,'credit',30,'live',
        'Automatic inter-store transfer from '||case when transfer.from_location_type='fc' then 'Poshakh FC' else 'Poshakh BR' end||' · transfer '||p_transfer_id::text,p_actor,p_transfer_id,transfer.from_location_type,unit.location_type)
      returning * into invoice;
  elsif invoice.vendor_id<>vendor.id or invoice.internal_transfer_from<>transfer.from_location_type or invoice.internal_transfer_to<>unit.location_type then
    raise exception 'Inter-store transfer invoice does not match the received stock';
  end if;
  update public.inventory_units set interstore_invoice_id=invoice.id,
    cost_status=case when unit.cost_status='set' and unit.unit_cost is not null then 'set' else 'pending' end,
    metadata=coalesce(metadata,'{}')||jsonb_build_object('interstoreTransferId',p_transfer_id,'interstoreFrom',transfer.from_location_type,'interstoreTo',unit.location_type,
      'sourcePurchaseInvoiceId',unit.purchase_invoice_id,'sourceUnitCostStatus',unit.cost_status)
    where id=unit.id and (interstore_invoice_id is distinct from invoice.id or cost_status not in ('set','pending'));
  insert into public.interstore_invoice_lines(invoice_id,inventory_unit_id,barcode,item_name,product_id,unit_type,size,quantity,unit_cost,cost_status)
    values(invoice.id,unit.id,unit.barcode,unit.item_name,unit.product_id,unit.unit_type,unit.size,unit.original_quantity,
      case when unit.cost_status='set' then unit.unit_cost else null end,case when unit.cost_status='set' then 'set' else 'pending' end)
    on conflict(invoice_id,inventory_unit_id) do nothing;
  update public.purchase_invoices target_invoice set amount_ex_gst=coalesce((select round(sum(line.unit_cost*line.quantity),2) from public.interstore_invoice_lines line where line.invoice_id=target_invoice.id and line.cost_status='set'),0),updated_at=now()
    where target_invoice.internal_transfer_id=p_transfer_id;
  return invoice.id;
end;
$$;
revoke all on function public.record_interstore_transfer_receipt(uuid,uuid,text) from public,anon,authenticated;
grant execute on function public.record_interstore_transfer_receipt(uuid,uuid,text) to service_role;

do $$
declare row record;
begin
  for row in
    select transfer.reference_id::uuid transfer_id, received.inventory_unit_id unit_id, received.performed_by actor
    from public.inventory_events received
    join lateral (select event.* from public.inventory_events event where event.inventory_unit_id=received.inventory_unit_id
      and event.event_type='transfer_out' and event.reference_type='inventory_operation'
      and event.reference_id ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' and event.occurred_at<=received.occurred_at
      order by event.occurred_at desc,event.id desc limit 1) transfer on true
    where received.event_type='transfer_in' and transfer.from_location_type in ('fc','br')
      and received.to_location_type in ('fc','br') and transfer.from_location_type<>received.to_location_type
    order by received.id
  loop
    perform public.record_interstore_transfer_receipt(row.transfer_id,row.unit_id,coalesce(row.actor,'System'));
  end loop;
end;
$$;

create or replace function public.set_pending_unit_cost(p_barcodes jsonb,p_unit_cost numeric,p_actor text,p_role text)
returns integer language plpgsql security definer set search_path=public as $$
declare changed integer;
begin
  if p_role not in ('admin','owner') then raise exception 'Only administrators can enter a purchase cost'; end if;
  if p_unit_cost is null or p_unit_cost < 0 then raise exception 'Enter a valid purchase cost'; end if;
  if jsonb_typeof(p_barcodes) is distinct from 'array' or jsonb_array_length(p_barcodes) not between 1 and 500 then raise exception 'Provide 1 to 500 barcodes'; end if;
  update public.inventory_units set unit_cost=p_unit_cost,cost_status='set',updated_at=now(),
      metadata=coalesce(metadata,'{}')||jsonb_build_object('costSetBy',p_actor,'costSetAt',now())
    where barcode in (select jsonb_array_elements_text(p_barcodes)) and (purchase_invoice_id is not null or interstore_invoice_id is not null) and cost_status in ('pending','set');
  get diagnostics changed=row_count;
  if changed<>jsonb_array_length(p_barcodes) then raise exception 'Some barcodes are not invoice-linked stock'; end if;
  return changed;
end;
$$;
revoke all on function public.set_pending_unit_cost(jsonb,numeric,text,text) from public,anon,authenticated;
grant execute on function public.set_pending_unit_cost(jsonb,numeric,text,text) to service_role;

do $$
declare definition text:=pg_get_functiondef('public.universal_inventory_operation(uuid,text,jsonb,text,text,text,text,text,numeric,text,text,jsonb)'::regprocedure); anchor text; replacement text;
begin
  if position('record_interstore_transfer_receipt' in definition)=0 then
    anchor:=E'  transfer_event public.inventory_events%rowtype;';
    replacement:=anchor||E'\n  transfer_invoice_id uuid;\n  transfer_cost_invoice uuid;\n  transfer_cost numeric;\n  transfer_cost_status text;';
    if position(anchor in definition)=0 then raise exception 'Inter-store transfer declaration anchor not found'; end if;
    definition:=replace(definition,anchor,replacement);

    anchor:=E'        if amount<unit.current_quantity then\n          perform public.record_inventory_event(unit.barcode,''quantity_adjustment'',null,null,null,-amount,''inventory_operation'',p_id::text,p_actor,''Cut for stock transfer'',jsonb_build_object(''aggregateSynced'',true,''cutMetres'',amount));\n          unit := public.create_inventory_unit(''POSH-U-'' || upper(replace(gen_random_uuid()::text,''-'','''')),''fabric_cut'',unit.item_name,unit.product_id,unit.sku,null,unit.color,amount,unit.unit_of_measure,\n            unit.location_type,unit.location_id,unit.location_name,p_actor,jsonb_build_object(''source'',''transfer-cut'',''parentUnitId'',unit.id,''labelAttached'',false));\n        end if;';
    replacement:=E'        if amount<unit.current_quantity then\n          transfer_cost_invoice:=unit.purchase_invoice_id; transfer_cost:=unit.unit_cost; transfer_cost_status:=unit.cost_status;\n          perform public.record_inventory_event(unit.barcode,''quantity_adjustment'',null,null,null,-amount,''inventory_operation'',p_id::text,p_actor,''Cut for stock transfer'',jsonb_build_object(''aggregateSynced'',true,''cutMetres'',amount));\n          unit := public.create_inventory_unit(''POSH-U-'' || upper(replace(gen_random_uuid()::text,''-'','''')),''fabric_cut'',unit.item_name,unit.product_id,unit.sku,null,unit.color,amount,unit.unit_of_measure,\n            unit.location_type,unit.location_id,unit.location_name,p_actor,jsonb_build_object(''source'',''transfer-cut'',''parentUnitId'',unit.id,''labelAttached'',false));\n          update public.inventory_units set purchase_invoice_id=transfer_cost_invoice,unit_cost=transfer_cost,cost_status=transfer_cost_status where id=unit.id returning * into unit;\n        end if;';
    if position(anchor in definition)=0 then raise exception 'Inter-store partial-fabric transfer anchor not found'; end if;
    definition:=replace(definition,anchor,replacement);

    anchor:=E'      current_unit := public.record_inventory_event(barcode_text,''transfer_in'',unit.location_type,unit.location_id,unit.location_name,0,''inventory_operation'',p_id::text,p_actor,p_reason,jsonb_build_object(''aggregateSynced'',true,''transferId'',transfer_event.reference_id));';
    replacement:=anchor||E'\n      if transfer_event.from_location_type in (''fc'',''br'') and unit.location_type in (''fc'',''br'') then\n        transfer_invoice_id:=public.record_interstore_transfer_receipt(transfer_event.reference_id::uuid,current_unit.id,p_actor);\n      end if;';
    if position(anchor in definition)=0 then raise exception 'Inter-store receipt invoice anchor not found'; end if;
    definition:=replace(definition,anchor,replacement);
    execute definition;
  end if;
end;
$$;

revoke all on function public.sync_interstore_invoice_total() from public,anon,authenticated;
notify pgrst,'reload schema';
commit;
