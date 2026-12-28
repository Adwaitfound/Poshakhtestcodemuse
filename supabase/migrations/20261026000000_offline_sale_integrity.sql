-- Keep bill snapshots intact and count each requested line once, not once per barcode.
create or replace function public.master_offline_sell_readymades(
  p_order_id uuid, p_store_id text, p_customer_name text, p_phone text,
  p_items jsonb, p_paid numeric, p_payment_mode text, p_performed_by text,
  p_customer_id text default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  previous_bill jsonb;
  requested record;
  product public.fabrics%rowtype;
  branch public.fc_fabrics%rowtype;
  details jsonb;
  breakdown jsonb;
  physical_unit public.inventory_units%rowtype;
  scanned_barcode text;
  available numeric;
  committed numeric;
  stock_size text;
  item_type text;
  item_name text;
  shared_product boolean;
  price numeric;
  total numeric := 0;
  paid numeric;
  bill_number bigint;
  sale_items jsonb := '[]';
  sale jsonb;
  customer_data jsonb;
  customer_store_tags jsonb;
begin
  if p_order_id is null then raise exception 'A sale ID is required'; end if;
  if p_store_id is null or p_store_id not in ('fc','br') then raise exception 'Select Poshakh FC or Poshakh BR'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_order_id::text,0));
  select data into previous_bill from public.offline_orders where id=p_order_id::text for update;
  if found then
    if coalesce(previous_bill->>'storeId','fc')<>p_store_id then raise exception 'Sale ID already belongs to another store'; end if;
    return previous_bill;
  end if;
  if nullif(trim(p_customer_name),'') is null then raise exception 'Customer name is required'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 100 then
    raise exception 'Select 1 to 100 items';
  end if;
  if exists(select 1 from jsonb_array_elements(p_items) entry where
    (coalesce(entry->>'stockId','') not like 'online_outfit:%' and coalesce(entry->>'stockId','') not like 'fc_fab:%')
    or coalesce((entry->>'qty')::numeric,0)<=0
    or (entry->>'qty')::numeric::text in ('NaN','Infinity','-Infinity')
    or jsonb_typeof(entry->'barcodes') is distinct from 'array'
    or jsonb_array_length(entry->'barcodes')=0
    or (coalesce(entry->>'unitType','')='fabric_roll' and
      (jsonb_array_length(entry->'barcodes')<>1 or (entry->>'qty')::numeric<>round((entry->>'qty')::numeric,3)))
    or (coalesce(entry->>'unitType','')<>'fabric_roll' and
      (entry->>'qty')::numeric<>jsonb_array_length(entry->'barcodes'))
    or (entry->>'stockId' like 'online_outfit:%' and nullif(trim(entry->>'size'),'') is null)
  ) then raise exception 'Every piece needs a matching scanned barcode; fabric rolls need one barcode and positive metres'; end if;
  if exists(select barcode from jsonb_array_elements(p_items) entry
    cross join lateral jsonb_array_elements_text(entry->'barcodes') barcode
    group by barcode having count(*)>1) then raise exception 'A barcode can only be sold once per bill'; end if;

  if p_customer_id is not null then
    select data into customer_data from public.offline_customers where id=p_customer_id for update;
    if not found then raise exception 'Shared customer record was not found'; end if;
    customer_store_tags := case when jsonb_typeof(customer_data->'storeTags')='array' then customer_data->'storeTags' else '[]'::jsonb end;
    if not customer_store_tags ? p_store_id then customer_store_tags := customer_store_tags || jsonb_build_array(p_store_id); end if;
    update public.offline_customers set data=customer_data || jsonb_build_object(
      'storeTags',customer_store_tags,'createdFromStore',coalesce(customer_data->>'createdFromStore',p_store_id),'updatedAt',now()
    ) where id=p_customer_id;
  end if;

  for requested in
    select grouped.*, array(
      select barcode from jsonb_array_elements(p_items) entry
      cross join lateral jsonb_array_elements_text(entry->'barcodes') barcode
      where entry->>'stockId'=grouped.stock_id
        and nullif(trim(entry->>'size'),'') is not distinct from grouped.size
        and (grouped.roll_barcode is null or entry->'barcodes'->>0=grouped.roll_barcode)
      order by barcode
    ) as barcodes
    from (
      select entry->>'stockId' as stock_id,
        substring(entry->>'stockId' from case when entry->>'stockId' like 'online_outfit:%' then 15 else 8 end) as product_id,
        nullif(trim(entry->>'size'),'') as size,
        max(coalesce(entry->>'unitType','')) as unit_type,
        sum((entry->>'qty')::numeric) as quantity,
        case when entry->>'unitType'='fabric_roll' then entry->'barcodes'->>0 end as roll_barcode
      from jsonb_array_elements(p_items) entry group by 1,2,3,6
    ) grouped order by stock_id,size
  loop
    shared_product := requested.stock_id like 'online_outfit:%';
    item_type := null;
    stock_size := requested.size;
    if shared_product then
      select * into product from public.fabrics where id::text=requested.product_id for update;
      if not found or lower(coalesce(product.type,''))='fabric' then raise exception 'Readymade product was not found'; end if;
      available := coalesce((product."stockBreakdown"->>stock_size)::numeric,0);
      select coalesce(sum(allocated_quantity),0) into committed from public.tailor_stock_commitments
        where product_id=requested.product_id and size=stock_size and stock_size<>'quantity';
      if requested.quantity>greatest(available-committed,0) then
        raise exception '% size %: only % unreserved pieces available',product.name,stock_size,greatest(available-committed,0);
      end if;
      price := coalesce(product."sellingPrice",0);
      item_name := product.name;
    else
      select * into branch from public.fc_fabrics
        where (id::text=requested.product_id or data->>'sourceFabricId'=requested.product_id)
          and store_id=p_store_id order by created_at limit 1 for update;
      if not found then raise exception 'Store item was not found'; end if;
      details := coalesce(branch.data,'{}');
      item_type := lower(coalesce(details->>'itemType','other'));
      item_name := details->>'name';
      price := coalesce(nullif(details->>'sellingPrice','')::numeric,0);
      if item_type='fabric' then
        if requested.unit_type<>'fabric_roll' or cardinality(requested.barcodes)<>1 then raise exception 'Scan one registered fabric roll per bill line'; end if;
        available := coalesce((details->>'stockMeters')::numeric,0);
      else
        available := coalesce((details->'stockBreakdown'->>stock_size)::numeric,
          (details->'sizeBreakdown'->>stock_size)::numeric,(details->>'quantity')::numeric,0);
      end if;
      if requested.quantity>available then raise exception '%: only % stock available',item_name,available; end if;
    end if;
    if nullif(trim(item_name),'') is null then raise exception 'Product name is missing. Reconcile this item before selling.'; end if;
    if price<=0 or price::text in ('NaN','Infinity','-Infinity') then raise exception '% has no selling price. Set it in Stock before selling.',item_name; end if;
    if item_type is distinct from 'fabric' and requested.quantity<>cardinality(requested.barcodes) then
      raise exception 'Scan one barcode per piece';
    end if;

    for scanned_barcode in select unnest(requested.barcodes) order by 1 loop
      select * into physical_unit from public.inventory_units where barcode=scanned_barcode for update;
      if not found or physical_unit.status not in ('available','back_room','on_rack') or physical_unit.current_quantity<=0 then
        raise exception 'Barcode % is unavailable for sale',scanned_barcode;
      end if;
      if physical_unit.location_type is distinct from p_store_id
        or (physical_unit.product_id is distinct from requested.product_id
          and (shared_product or physical_unit.product_id is distinct from branch.data->>'sourceFabricId'))
        or (item_type='fabric' and (physical_unit.unit_type not in ('fabric_roll','fabric_cut') or requested.quantity>physical_unit.current_quantity))
        or (item_type is distinct from 'fabric' and (physical_unit.unit_type not in ('outfit','accessory','other')
          or physical_unit.current_quantity<>1 or physical_unit.size is distinct from stock_size)) then
        raise exception 'Barcode % is unavailable for this store, product or size',scanned_barcode;
      end if;
    end loop;

    if shared_product then
      update public.fabrics set "stockBreakdown"=jsonb_set(coalesce(product."stockBreakdown",'{}'),array[stock_size],to_jsonb(available-requested.quantity)),
        "updatedAt"=now() where id::text=requested.product_id;
    elsif item_type='fabric' then
      update public.fc_fabrics set data=details || jsonb_build_object('stockMeters',available-requested.quantity) where id=branch.id;
    elsif stock_size is not null and (details ? 'stockBreakdown' or details ? 'sizeBreakdown') then
      breakdown := jsonb_set(coalesce(details->'stockBreakdown',details->'sizeBreakdown','{}'),array[stock_size],to_jsonb(available-requested.quantity));
      update public.fc_fabrics set data=details || jsonb_build_object(
        'stockBreakdown',breakdown,'sizeBreakdown',breakdown,
        'quantity',(select coalesce(sum(value::numeric),0) from jsonb_each_text(breakdown))
      ) where id=branch.id;
    else
      update public.fc_fabrics set data=details || jsonb_build_object('quantity',available-requested.quantity) where id=branch.id;
    end if;

    for scanned_barcode in select unnest(requested.barcodes) order by 1 loop
      select * into physical_unit from public.inventory_units where barcode=scanned_barcode;
      perform public.record_inventory_event(p_barcode=>scanned_barcode,
        p_event_type=>case when item_type='fabric' and requested.quantity<physical_unit.current_quantity then 'quantity_adjustment' else 'sold' end,
        p_quantity_delta=>case when item_type='fabric' then -requested.quantity else -1 end,
        p_reference_type=>'offline_bill',p_reference_id=>p_order_id::text,p_performed_by=>p_performed_by,
        p_reason=>'Offline store sale',p_metadata=>jsonb_build_object('storeId',p_store_id,'aggregateSynced',true));
    end loop;
    total := total+price*requested.quantity;
    sale_items := sale_items || jsonb_build_array(jsonb_build_object(
      'stockId',requested.stock_id,'productId',requested.product_id,'itemName',item_name,
      'size',stock_size,'qty',requested.quantity,'price',price,
      'unitType',case when item_type='fabric' then 'fabric_roll' else requested.unit_type end,
      'stockSource',case when shared_product then 'shared_readymade' else p_store_id end,
      'barcodes',to_jsonb(requested.barcodes)
    ));
  end loop;
  paid := coalesce(p_paid,total);
  if paid<0 or paid>total or paid::text in ('NaN','Infinity','-Infinity') then raise exception 'Payment must be between zero and the total'; end if;
  insert into public.offline_store_bill_counters(store_id,last_number) values(p_store_id,1)
    on conflict(store_id) do update set last_number=offline_store_bill_counters.last_number+1,updated_at=now()
    returning last_number into bill_number;
  sale := jsonb_build_object(
    'orderNumber',(case when p_store_id='fc' then 'FC-R-' else 'BR-R-' end)||lpad(bill_number::text,6,'0'),
    'orderType','readymade','storeId',p_store_id,'storeName',case when p_store_id='fc' then 'Poshakh FC Offline' else 'Poshakh BR Offline' end,
    'customerName',trim(p_customer_name),'customerId',p_customer_id,'phone',coalesce(p_phone,''),
    'items',sale_items,'totalAmount',total,'totalBill',total,'paidAmount',paid,'advancePaid',paid,
    'balanceAmount',total-paid,'balanceDue',total-paid,'paymentMode',coalesce(nullif(trim(p_payment_mode),''),'Cash'),
    'status',case when paid=total then 'Paid' else 'Partial' end,
    'stockSource','shared_readymade','createdBy',p_performed_by,'createdAt',now()
  );
  insert into public.offline_orders(id,data,created_at) values(p_order_id::text,sale,now());
  return sale;
end;
$$;
revoke all on function public.master_offline_sell_readymades(uuid,text,text,text,jsonb,numeric,text,text,text) from public,anon,authenticated;
grant execute on function public.master_offline_sell_readymades(uuid,text,text,text,jsonb,numeric,text,text,text) to service_role;

-- Cancellation and other size-based movements must update the same total as sales.
create or replace function public.sync_offline_piece_quantity()
returns trigger language plpgsql set search_path=public as $$
declare
  breakdown jsonb;
begin
  if lower(coalesce(new.data->>'itemType','other'))<>'fabric' then
    breakdown := coalesce(new.data->'stockBreakdown',new.data->'sizeBreakdown');
    if jsonb_typeof(breakdown)='object' and breakdown<>'{}'::jsonb then
      if tg_op='UPDATE' and breakdown=jsonb_build_object('quantity',breakdown->'quantity')
        and breakdown=coalesce(old.data->'stockBreakdown',old.data->'sizeBreakdown')
        and new.data->'quantity' is distinct from old.data->'quantity' then
        breakdown := jsonb_build_object('quantity',new.data->'quantity');
        new.data := new.data || jsonb_build_object('stockBreakdown',breakdown,'sizeBreakdown',breakdown);
      end if;
      new.data := new.data || jsonb_build_object('quantity',
        (select coalesce(sum(value::numeric),0) from jsonb_each_text(breakdown)));
    end if;
  end if;
  return new;
end;
$$;
create trigger fc_fabrics_sync_piece_quantity before insert or update of data on public.fc_fabrics
for each row execute function public.sync_offline_piece_quantity();

notify pgrst, 'reload schema';
