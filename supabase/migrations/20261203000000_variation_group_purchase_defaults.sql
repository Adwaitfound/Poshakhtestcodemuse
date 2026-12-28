begin;
set local lock_timeout='5s';

alter table public.offline_stock_groups
  add column if not exists purchase_invoice_id uuid references public.purchase_invoices(id),
  add column if not exists purchase_unit_cost numeric;

create or replace function public.save_offline_product_group_purchase(
  p_id uuid,p_store text,p_name text,p_price numeric,p_notes text,p_image text,
  p_members jsonb,p_expected_version integer,p_actor text,p_role text,p_item_type text,p_purchase jsonb,p_opening jsonb
) returns jsonb language plpgsql security definer set search_path=public as $$
declare
  saved jsonb;
  invoice_id uuid;
  unit_cost numeric;
  existing_invoice uuid;
  invoice public.purchase_invoices%rowtype;
  entry jsonb;
  member jsonb;
  quantity numeric;
  variants jsonb;
  size_entry record;
  units jsonb := '[]'::jsonb;
  opening_total numeric := 0;
  operation_id uuid;
  units_before integer;
  vendor_name text;
begin
  if p_role is null or p_role not in ('admin','owner') then raise exception 'Administrator access required'; end if;
  if jsonb_typeof(coalesce(p_opening,'[]'::jsonb)) is distinct from 'array' or jsonb_array_length(coalesce(p_opening,'[]'::jsonb))>100 then
    raise exception 'Provide valid opening stock';
  end if;
  if exists(select 1 from jsonb_array_elements(coalesce(p_opening,'[]'::jsonb)) x
      where jsonb_typeof(x) is distinct from 'object' or jsonb_typeof(x->'id') is distinct from 'string'
        or exists(select 1 from jsonb_object_keys(x) k where k not in ('id','quantity','variants')))
    or (select count(distinct x->>'id') from jsonb_array_elements(coalesce(p_opening,'[]'::jsonb)) x)
      <>jsonb_array_length(coalesce(p_opening,'[]'::jsonb)) then raise exception 'Provide unique opening stock variations'; end if;
  if p_purchase is not null then
    if jsonb_typeof(p_purchase) is distinct from 'object'
      or exists(select 1 from jsonb_object_keys(p_purchase) k where k not in ('invoiceId','unitCost'))
      or not (p_purchase ? 'invoiceId' and p_purchase ? 'unitCost')
      or jsonb_typeof(p_purchase->'invoiceId') not in ('string','null')
      or jsonb_typeof(p_purchase->'unitCost') not in ('number','null') then
      raise exception 'Provide a valid invoice and purchase cost';
    end if;
    invoice_id := nullif(p_purchase->>'invoiceId','')::uuid;
    unit_cost := (p_purchase->>'unitCost')::numeric;
    if unit_cost is not null and (unit_cost < 0 or unit_cost > 10000000 or unit_cost <> round(unit_cost,2)
      or unit_cost::text in ('NaN','Infinity','-Infinity')) then raise exception 'Enter a valid purchase cost'; end if;
    if invoice_id is null and unit_cost is not null then raise exception 'Choose an invoice before entering a purchase cost'; end if;
    select purchase_invoice_id into existing_invoice from public.offline_stock_groups where id=p_id;
    if invoice_id is not null then
      select * into invoice from public.purchase_invoices where id=invoice_id for share;
      if not found or invoice.internal_transfer_id is not null then raise exception 'Choose a supplier invoice'; end if;
      if invoice.status <> 'live' and invoice_id is distinct from existing_invoice then raise exception 'Choose a live supplier invoice'; end if;
      select name into vendor_name from public.vendors where id=invoice.vendor_id;
    end if;
  end if;
  saved := public.save_offline_product_group_photos(p_id,p_store,p_name,p_price,p_notes,p_image,
    p_members,p_expected_version,p_actor,p_role,p_item_type);
  if p_purchase is not null then
    update public.offline_stock_groups set purchase_invoice_id=invoice_id,purchase_unit_cost=unit_cost
      where id=p_id returning to_jsonb(offline_stock_groups) into saved;
    update public.offline_stock_group_history set snapshot=jsonb_set(snapshot,'{group}',saved)
      where group_id=p_id and snapshot->'group'->>'version'=saved->>'version';
  end if;
  for entry in select value from jsonb_array_elements(coalesce(p_opening,'[]'::jsonb)) loop
    select value into member from jsonb_array_elements(p_members) m(value)
      where value->>'id'=entry->>'id' and value->'isNew'='true'::jsonb;
    if member is null then raise exception 'Opening stock can only be recorded for a new variation'; end if;
    operation_id := md5('group-opening:'||p_id::text||':'||(entry->>'id'))::uuid;
    units_before := jsonb_array_length(units);
    if p_item_type='Fabric' then
      if jsonb_typeof(entry->'quantity') is distinct from 'number' or entry ? 'variants' then raise exception 'Enter opening metres'; end if;
      quantity := (entry->>'quantity')::numeric;
      if quantity<0 or quantity>1000000 or quantity<>round(quantity,3) then raise exception 'Enter valid opening metres'; end if;
      if quantity>0 then
        units := units || public.universal_stock_receipt(operation_id,entry->>'id',p_store,null,quantity,
          'Opening stock for '||trim(p_name),p_actor,p_role,invoice_id,unit_cost);
      end if;
    else
      if jsonb_typeof(entry->'variants') is distinct from 'object' or entry ? 'quantity'
        or (select count(*) from jsonb_object_keys(entry->'variants')) not between 1 and 20 then raise exception 'Enter opening quantities by size'; end if;
      variants := '{}'::jsonb;
      for size_entry in select key,value from jsonb_each(entry->'variants') loop
        if jsonb_typeof(size_entry.value) is distinct from 'number'
          or (jsonb_array_length(coalesce(member->'sizes','[]'::jsonb))=0 and size_entry.key<>'quantity')
          or (jsonb_array_length(coalesce(member->'sizes','[]'::jsonb))>0
            and not exists(select 1 from jsonb_array_elements_text(member->'sizes') s where s=size_entry.key)) then
          raise exception 'Enter opening quantities for the variation sizes';
        end if;
        quantity := (size_entry.value#>>'{}')::numeric;
        if quantity<0 or quantity<>trunc(quantity) or quantity>500 then raise exception 'Enter whole opening pieces'; end if;
        opening_total := opening_total+quantity;
        if quantity>0 then variants := variants || jsonb_build_object(size_entry.key,quantity); end if;
      end loop;
      if opening_total>500 then raise exception 'Receive at most 500 pieces in one group'; end if;
      if variants<>'{}'::jsonb then
        units := units || public.universal_stock_batch_receipt(operation_id,entry->>'id',p_store,variants,
          'Opening stock for '||trim(p_name),p_actor,p_role,invoice_id,unit_cost);
      end if;
    end if;
    if invoice_id is not null and jsonb_array_length(units)>units_before then
      update public.fc_fabrics set data=data || jsonb_build_object('invoiceId',invoice_id,'invoiceCode',invoice.code,'vendorName',coalesce(vendor_name,''))
        || case when unit_cost is null then '{}'::jsonb
          when p_item_type='Fabric' then jsonb_build_object('costPerMeter',unit_cost)
          else jsonb_build_object('costPrice',unit_cost) end
        where id::text=entry->>'id' and store_id=p_store;
      if not found then raise exception 'New variation was not found'; end if;
    end if;
  end loop;
  return jsonb_build_object('group',saved,'units',units);
end;
$$;
revoke all on function public.save_offline_product_group_purchase(uuid,text,text,numeric,text,text,jsonb,integer,text,text,text,jsonb,jsonb) from public,anon,authenticated;
grant execute on function public.save_offline_product_group_purchase(uuid,text,text,numeric,text,text,jsonb,integer,text,text,text,jsonb,jsonb) to service_role;
commit;
