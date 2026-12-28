-- Vendor purchase invoices (referenced, not itemised), invoice payments,
-- and per-piece purchase cost on inventory_units.

alter table public.vendors add column if not exists short_code text;
alter table public.vendors add column if not exists gstin text;
create unique index if not exists vendors_short_code_key on public.vendors (upper(short_code)) where short_code is not null;

create table if not exists public.purchase_invoices (
  id uuid primary key default gen_random_uuid(),
  vendor_id text not null references public.vendors(id),
  invoice_no text not null check (length(trim(invoice_no)) between 1 and 40),
  code text not null,
  invoice_date date not null,
  received_at text check (received_at in ('online','fc','br')),
  amount_ex_gst numeric(12,2) not null check (amount_ex_gst >= 0),
  gst_enabled boolean not null default false,
  gst_rate numeric(5,2) not null default 0 check (gst_rate in (0,3,5,12,18,28,40)),
  gst_amount numeric(12,2) generated always as (case when gst_enabled then round(amount_ex_gst * gst_rate / 100, 2) else 0 end) stored,
  total numeric(12,2) generated always as (amount_ex_gst + case when gst_enabled then round(amount_ex_gst * gst_rate / 100, 2) else 0 end) stored,
  payment_type text not null check (payment_type in ('credit','advance','paid_on_delivery','partial')),
  credit_days integer not null default 0 check (credit_days between 0 and 365),
  due_date date generated always as (invoice_date + credit_days) stored,
  status text not null default 'live' check (status in ('live','closed')),
  photo_url text,
  notes text,
  created_by text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  closed_at timestamptz
);
create unique index if not exists purchase_invoices_vendor_no_key on public.purchase_invoices (vendor_id, upper(trim(invoice_no)));
create index if not exists purchase_invoices_status_idx on public.purchase_invoices (status, invoice_date desc);

create table if not exists public.purchase_invoice_payments (
  id uuid primary key default gen_random_uuid(),
  invoice_id uuid not null references public.purchase_invoices(id) on delete restrict,
  paid_on date not null,
  amount numeric(12,2) not null check (amount > 0),
  mode text not null check (mode in ('cash','upi','bank','cheque','card','other')),
  reference text,
  note text,
  created_by text,
  created_at timestamptz not null default now()
);
create index if not exists purchase_invoice_payments_invoice_idx on public.purchase_invoice_payments (invoice_id, paid_on);

-- 'opening' = stock that existed before invoices; 'none' = not a vendor purchase (production, corrections).
alter table public.inventory_units add column if not exists purchase_invoice_id uuid references public.purchase_invoices(id);
alter table public.inventory_units add column if not exists unit_cost numeric(12,2) check (unit_cost >= 0);
alter table public.inventory_units add column if not exists cost_status text not null default 'opening';
alter table public.inventory_units alter column cost_status set default 'none';
alter table public.inventory_units drop constraint if exists inventory_units_cost_status_check;
alter table public.inventory_units add constraint inventory_units_cost_status_check check (cost_status in ('set','pending','opening','none'));
create index if not exists inventory_units_invoice_idx on public.inventory_units (purchase_invoice_id) where purchase_invoice_id is not null;
create index if not exists inventory_units_cost_pending_idx on public.inventory_units (cost_status) where cost_status = 'pending';

alter table public.purchase_invoices enable row level security;
alter table public.purchase_invoice_payments enable row level security;
revoke all on public.purchase_invoices, public.purchase_invoice_payments from public, anon, authenticated;
grant all on public.purchase_invoices, public.purchase_invoice_payments to service_role;

drop function if exists public.universal_stock_batch_receipt(uuid,text,text,jsonb,text,text,text);
drop function if exists public.universal_stock_receipt(uuid,text,text,text,numeric,text,text,text);

create or replace function public.universal_stock_receipt(p_id uuid,p_product_id text,p_location text,p_size text,p_quantity numeric,p_reference text,p_actor text,p_role text,p_invoice_id uuid default null,p_unit_cost numeric default null)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  saved public.inventory_operations%rowtype;
  product public.fabrics%rowtype;
  branch public.fc_fabrics%rowtype;
  invoice public.purchase_invoices%rowtype;
  request_data jsonb := jsonb_build_object('action','add','productId',p_product_id,'location',p_location,'size',p_size,'quantity',p_quantity,'reference',p_reference,'actor',p_actor,'role',p_role,'invoiceId',p_invoice_id,'unitCost',p_unit_cost);
  fabric boolean;
  labels jsonb := '[]';
  result jsonb;
  ordinal integer;
  item_name text;
  is_admin boolean := p_role in ('admin','owner');
  reference text := nullif(trim(p_reference),'');
  cost_state text;
begin
  if p_role not in ('admin','owner','fc') or (p_role='fc' and p_location not in ('fc','br')) then raise exception 'Stock receipt access required'; end if;
  if p_location not in ('online','fc','br','fba') or p_location is null or p_quantity <= 0 or p_quantity is null then raise exception 'Valid location and positive receipt quantity required'; end if;
  if p_invoice_id is not null then
    select * into invoice from public.purchase_invoices where id=p_invoice_id;
    if not found then raise exception 'Purchase invoice was not found'; end if;
    if invoice.status <> 'live' then raise exception 'Invoice % is closed. Ask an admin to reopen it.', invoice.code; end if;
    reference := coalesce(reference, 'Invoice ' || invoice.code);
  elsif not is_admin then
    raise exception 'Select the purchase invoice for this stock';
  end if;
  if reference is null then raise exception 'Supplier receipt or production reference is required'; end if;
  if p_unit_cost is not null and (p_unit_cost < 0 or not is_admin) then raise exception 'Only administrators can enter a purchase cost'; end if;
  cost_state := case when p_invoice_id is null then 'none' when p_unit_cost is null then 'pending' else 'set' end;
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
  update public.inventory_units set purchase_invoice_id=p_invoice_id, unit_cost=p_unit_cost, cost_status=cost_state
    where barcode in (select entry->>'barcode' from jsonb_array_elements(result) entry);
  insert into public.inventory_operations(id,request,result,performed_by) values(p_id,request_data,result,p_actor);
  return result;
end;
$$;
revoke all on function public.universal_stock_receipt(uuid,text,text,text,numeric,text,text,text,uuid,numeric) from public,anon,authenticated;
grant execute on function public.universal_stock_receipt(uuid,text,text,text,numeric,text,text,text,uuid,numeric) to service_role;

create or replace function public.universal_stock_batch_receipt(p_id uuid,p_product_id text,p_location text,p_variants jsonb,p_reference text,p_actor text,p_role text,p_invoice_id uuid default null,p_unit_cost numeric default null)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  saved public.inventory_operations%rowtype;
  request_data jsonb := jsonb_build_object('action','addVariants','productId',p_product_id,'location',p_location,'variants',p_variants,'reference',p_reference,'actor',p_actor,'role',p_role,'invoiceId',p_invoice_id,'unitCost',p_unit_cost);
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
    result := result || public.universal_stock_receipt(gen_random_uuid(),p_product_id,p_location,variant.key,variant.value::numeric,p_reference,p_actor,p_role,p_invoice_id,p_unit_cost);
  end loop;
  insert into public.inventory_operations(id,request,result,performed_by) values(p_id,request_data,result,p_actor);
  return result;
end;
$$;
revoke all on function public.universal_stock_batch_receipt(uuid,text,text,jsonb,text,text,text,uuid,numeric) from public,anon,authenticated;
grant execute on function public.universal_stock_batch_receipt(uuid,text,text,jsonb,text,text,text,uuid,numeric) to service_role;

-- Admin fills in cost for employee-received pieces.
create or replace function public.set_pending_unit_cost(p_barcodes jsonb,p_unit_cost numeric,p_actor text,p_role text)
returns integer language plpgsql security definer set search_path=public as $$
declare
  changed integer;
begin
  if p_role not in ('admin','owner') then raise exception 'Only administrators can enter a purchase cost'; end if;
  if p_unit_cost is null or p_unit_cost < 0 then raise exception 'Enter a valid purchase cost'; end if;
  if jsonb_typeof(p_barcodes) is distinct from 'array' or jsonb_array_length(p_barcodes) not between 1 and 500 then raise exception 'Provide 1 to 500 barcodes'; end if;
  update public.inventory_units set unit_cost=p_unit_cost, cost_status='set', updated_at=now(),
      metadata=coalesce(metadata,'{}') || jsonb_build_object('costSetBy',p_actor,'costSetAt',now())
    where barcode in (select jsonb_array_elements_text(p_barcodes)) and purchase_invoice_id is not null and cost_status in ('pending','set');
  get diagnostics changed = row_count;
  if changed <> jsonb_array_length(p_barcodes) then raise exception 'Some barcodes are not invoice-linked stock'; end if;
  return changed;
end;
$$;
revoke all on function public.set_pending_unit_cost(jsonb,numeric,text,text) from public,anon,authenticated;
grant execute on function public.set_pending_unit_cost(jsonb,numeric,text,text) to service_role;
