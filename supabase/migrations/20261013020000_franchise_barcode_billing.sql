create table if not exists public.franchise_bill_counters(franchise_id text primary key,last_number bigint not null default 0);
alter table public.franchise_bill_counters enable row level security;
revoke all on public.franchise_bill_counters from anon,authenticated;
grant all on public.franchise_bill_counters to service_role;

create or replace function public.universal_franchise_bill(p_id uuid,p_franchise_id text,p_customer jsonb,p_items jsonb,p_paid numeric,p_payment text,p_actor text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  previous_bill public.franchise_orders%rowtype;
  stock public.franchise_stock%rowtype;
  unit public.inventory_units%rowtype;
  entry jsonb;
  barcode_text text;
  product_id text;
  bill_quantity integer;
  price numeric;
  total numeric := 0;
  paid numeric;
  lines jsonb := '[]';
  bill_number text;
  sequence_number bigint;
  stock_size text;
  populated public.franchise_orders%rowtype;
begin
  if nullif(trim(p_franchise_id),'') is null or nullif(trim(p_customer->>'name'),'') is null then raise exception 'Franchise and customer required'; end if;
  if jsonb_typeof(p_items) is distinct from 'array' or jsonb_array_length(p_items) not between 1 and 500 then raise exception 'Provide bill items'; end if;
  perform pg_advisory_xact_lock(hashtextextended('franchise-bill:' || p_id,0));
  select * into previous_bill from public.franchise_orders where id::text=p_id::text;
  if found then
    if previous_bill.franchise_id::text<>p_franchise_id then raise exception 'Bill belongs to another franchise'; end if;
    return to_jsonb(previous_bill);
  end if;
  for entry in select value from jsonb_array_elements(p_items) loop
    if nullif(entry->>'stockItemId','') is null or coalesce((entry->>'manual')::boolean,false)
      or jsonb_typeof(entry->'barcodes') is distinct from 'array' or jsonb_array_length(entry->'barcodes')<>coalesce((entry->>'qty')::integer,0)
      or coalesce((entry->>'qty')::numeric,0)<=0 or (entry->>'qty')::numeric<>trunc((entry->>'qty')::numeric) then raise exception 'Scan one registered physical barcode per billed piece'; end if;
  end loop;
  if (select count(*) from jsonb_array_elements(p_items) line cross join lateral jsonb_array_elements_text(line->'barcodes') code) <>
    (select count(distinct code) from jsonb_array_elements(p_items) line cross join lateral jsonb_array_elements_text(line->'barcodes') code) then raise exception 'A barcode can only be sold once'; end if;
  for product_id in select distinct warehouse_item_id::text from public.franchise_stock where id::text in (select value->>'stockItemId' from jsonb_array_elements(p_items)) order by 1 loop
    perform pg_advisory_xact_lock(hashtextextended('barcode-product:' || product_id,0));
  end loop;
  for entry in select value from jsonb_array_elements(p_items) order by value->>'stockItemId' loop
    select * into stock from public.franchise_stock where id::text=entry->>'stockItemId' and franchise_id::text=p_franchise_id for update;
    if not found or stock.warehouse_item_id is null then raise exception 'Franchise stock product link is missing'; end if;
    bill_quantity := (entry->>'qty')::integer;
    if bill_quantity>coalesce(stock.quantity,0) then raise exception 'Insufficient franchise stock'; end if;
    price := coalesce(stock.selling_price,0);
    if price<=0 then raise exception 'Set a verified selling price before billing'; end if;
    stock_size := substring(stock.item_name from 'Size ([A-Za-z0-9]+)');
    for barcode_text in select value from jsonb_array_elements_text(entry->'barcodes') order by value loop
      select * into unit from public.inventory_units where barcode=barcode_text for update;
      if not found or unit.location_type<>'franchise' or unit.location_id is distinct from p_franchise_id
        or unit.product_id is distinct from stock.warehouse_item_id::text or coalesce(unit.size,'quantity')<>coalesce(stock_size,'quantity')
        or unit.unit_type not in ('outfit','accessory','other') or unit.status not in ('available','back_room','on_rack') or unit.current_quantity<>1 then
        raise exception 'Barcode unavailable for this franchise stock item';
      end if;
    end loop;
    update public.franchise_stock set quantity=stock.quantity-bill_quantity,sold_count=coalesce(sold_count,0)+bill_quantity,updated_at=now() where id=stock.id;
    if stock.quantity-bill_quantity<=2 and not exists(select 1 from public.stock_requests where franchise_id::text=p_franchise_id and item_id::text=stock.id::text and status in ('AutoRequested','Requested')) then
      insert into public.stock_requests(franchise_id,franchise_name,item_id,item_name,requested_qty,status,auto_triggered,remaining_qty,created_at,created_by)
        values(p_franchise_id,p_customer->>'franchiseName',stock.id,stock.item_name,5,'AutoRequested',true,stock.quantity-bill_quantity,now(),'system');
    end if;
    for barcode_text in select value from jsonb_array_elements_text(entry->'barcodes') order by value loop
      perform public.record_inventory_event(barcode_text,'sold',null,null,null,-1,'franchise_bill',p_id::text,p_actor,'Franchise barcode bill','{}');
    end loop;
    lines := lines || jsonb_build_array(jsonb_build_object('stockItemId',stock.id,'productId',stock.warehouse_item_id,'itemName',stock.item_name,'qty',bill_quantity,'price',price,'barcodes',entry->'barcodes'));
    total := total+price*bill_quantity;
  end loop;
  paid := coalesce(p_paid,0);
  if paid<0 then raise exception 'Paid amount cannot be negative'; end if;
  paid := least(paid,total);
  insert into public.franchise_bill_counters(franchise_id,last_number) values(p_franchise_id,1)
    on conflict(franchise_id) do update set last_number=franchise_bill_counters.last_number+1 returning last_number into sequence_number;
  bill_number := 'F-' || upper(p_franchise_id) || '-' || lpad(sequence_number::text,6,'0');
  select * into populated from jsonb_populate_record(null::public.franchise_orders,jsonb_build_object('id',p_id,'franchise_id',p_franchise_id,
    'franchise_name',p_customer->>'franchiseName','order_number',bill_number,'customer_name',p_customer->>'name','customer_phone',p_customer->>'phone',
    'customer_id',p_customer->>'id','items',lines,'total_amount',total,'paid_amount',paid,'balance_amount',total-paid,'payment_mode',p_payment,
    'status',case when paid=total then 'Paid' else 'Partial' end,'order_type','readymade','notes',p_customer->>'notes','created_by',p_actor,'created_at',now(),
    'data',jsonb_build_object('orderNumber',bill_number,'franchiseId',p_franchise_id,'orderType','readymade','items',lines,'totalAmount',total,'paidAmount',paid,'balanceAmount',total-paid)));
  insert into public.franchise_orders(id,franchise_id,franchise_name,order_number,customer_name,customer_phone,customer_id,items,total_amount,paid_amount,balance_amount,payment_mode,status,order_type,notes,created_by,created_at,data)
    values(populated.id,populated.franchise_id,populated.franchise_name,populated.order_number,populated.customer_name,populated.customer_phone,populated.customer_id,populated.items,populated.total_amount,populated.paid_amount,populated.balance_amount,populated.payment_mode,populated.status,populated.order_type,populated.notes,populated.created_by,populated.created_at,populated.data)
    returning * into previous_bill;
  return to_jsonb(previous_bill);
end;
$$;
revoke all on function public.universal_franchise_bill(uuid,text,jsonb,jsonb,numeric,text,text) from public,anon,authenticated;
grant execute on function public.universal_franchise_bill(uuid,text,jsonb,jsonb,numeric,text,text) to service_role;