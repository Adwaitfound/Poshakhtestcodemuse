begin;
set local lock_timeout = '5s';

create table public.offline_discount_offers (
  id uuid primary key default gen_random_uuid(),
  data jsonb not null,
  created_at timestamptz not null default now(),
  check (data->>'kind' in ('percent','fixed','buy2get1')),
  check (data->>'audience' in ('all','first','repeat','vip','winback'))
);
create unique index offline_discount_code on public.offline_discount_offers (upper(data->>'code'));
alter table public.offline_discount_offers enable row level security;
revoke all on public.offline_discount_offers from public,anon,authenticated;
grant all on public.offline_discount_offers to service_role;

create function public.offline_customer_phone(phone text) returns text
language sql immutable set search_path=public as $$
  select case when length(digits)=12 and left(digits,2)='91' then right(digits,10) else digits end
  from (select regexp_replace(coalesce(phone,''),'[^0-9]','','g') digits) normalized;
$$;
create index offline_orders_loyalty_phone on public.offline_orders
  (public.offline_customer_phone(coalesce(data->>'phone',data->>'customerPhone')));

create function public.offline_discount_quote(p_order jsonb,p_selection jsonb,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  subtotal numeric := round(coalesce((p_order->>'totalBill')::numeric,0),2);
  customer_phone text := public.offline_customer_phone(coalesce(p_order->>'phone',p_order->>'customerPhone'));
  purchases integer := 0;
  spent numeric := 0;
  last_purchase timestamptz;
  candidate record;
  offer jsonb;
  selected_offer jsonb := null;
  suggestions jsonb := '[]';
  amount numeric;
  offer_amount numeric := 0;
  manual_amount numeric := 0;
  manual jsonb := null;
  code text := upper(trim(coalesce(p_selection->>'code','')));
  free_total numeric := 0;
  manual_value numeric;
begin
  if p_role is null or p_role not in ('admin','owner','fc','staff','employee') then raise exception 'Offline access required'; end if;
  if subtotal<0 or subtotal::text in ('NaN','Infinity','-Infinity') or p_order->>'storeId' not in ('fc','br') then raise exception 'Invalid basket'; end if;
  if jsonb_typeof(p_selection) is distinct from 'object' then raise exception 'Invalid discount selection'; end if;
  if length(customer_phone)>=10 then
    select count(*),coalesce(sum(greatest(coalesce((data->>'totalBill')::numeric,(data->>'totalAmount')::numeric,0)
      -coalesce((data->>'refundedAmount')::numeric,0),0)),0),max(coalesce(nullif(data->>'createdAt','')::timestamptz,created_at))
      into purchases,spent,last_purchase from public.offline_orders
      where public.offline_customer_phone(coalesce(data->>'phone',data->>'customerPhone'))=customer_phone
        and id is distinct from p_order->>'id'
        and data->>'status' in ('Paid','Delivered')
        and data->>'storeId' in ('fc','br');
  end if;
  if exists(select 1 from jsonb_array_elements(coalesce(p_order->'items','[]')) item
    where coalesce((item->>'qty')::numeric,0)<0 or coalesce((item->>'price')::numeric,0)<0
      or item->>'qty' in ('NaN','Infinity','-Infinity') or item->>'price' in ('NaN','Infinity','-Infinity')
      or coalesce((item->>'qty')::numeric,0)>10000) then raise exception 'Invalid basket quantities or prices'; end if;
  -- Rank physical pieces, not bill lines. Six eligible pieces give the two cheapest free.
  with eligible as (
    select (item->>'price')::numeric price,(item->>'qty')::integer qty
    from jsonb_array_elements(coalesce(p_order->'items','[]')) item
    where coalesce(item->>'unitType','') not in ('fabric_roll','fabric_cut','fabric')
      and not (item ? 'lineType')
      and (item->>'qty')::numeric=trunc((item->>'qty')::numeric)
  ), pieces as (
    select price from eligible cross join lateral generate_series(1,qty)
  ), ranked as (
    select price,row_number() over(order by price) position,count(*) over() quantity from pieces
  ) select coalesce(sum(price) filter(where position<=floor(quantity/3.0)),0) into free_total from ranked;
  for candidate in select id,data from public.offline_discount_offers
    where (data->>'active')::boolean order by id loop
    offer := candidate.data || jsonb_build_object('id',candidate.id);
    if not (offer->'storeIds' ? (p_order->>'storeId'))
      or (nullif(offer->>'startsAt','')::timestamptz>now())
      or (nullif(offer->>'endsAt','')::timestamptz<=now())
      or subtotal<coalesce((offer->>'minSubtotal')::numeric,0)
      or purchases<coalesce((offer->>'minOrders')::integer,0)
      or spent<coalesce((offer->>'minSpend')::numeric,0)
      or (offer->>'audience'<>'all' and length(customer_phone)<10)
      or (offer->>'audience'='first' and purchases<>0)
      or (offer->>'audience'='repeat' and purchases<1)
      or (offer->>'audience'='vip' and purchases<1)
      or (offer->>'audience'='winback' and (last_purchase is null or last_purchase>now()-make_interval(days=>(offer->>'inactiveDays')::integer)))
      then continue; end if;
    amount := case offer->>'kind' when 'percent' then subtotal*(offer->>'value')::numeric/100
      when 'fixed' then (offer->>'value')::numeric when 'buy2get1' then free_total else 0 end;
    amount := round(greatest(least(amount,subtotal,coalesce((offer->>'maxDiscount')::numeric,subtotal)),0),2);
    if amount<=0 then continue; end if;
    suggestions := suggestions || jsonb_build_array(jsonb_build_object('offer',offer,'amount',amount));
    if upper(offer->>'code')=code then selected_offer:=offer; offer_amount:=amount; end if;
  end loop;
  if code<>'' and selected_offer is null then raise exception 'Code is invalid, inactive or not eligible for this customer/basket'; end if;
  select coalesce(jsonb_agg(entry order by (entry->>'amount')::numeric desc,entry->'offer'->>'code'),'[]')
    into suggestions from jsonb_array_elements(suggestions) entry;
  if p_selection ? 'manual' and p_selection->'manual'<>'null'::jsonb then
    if p_role not in ('admin','owner') then raise exception 'Only owners and admins can apply manual discounts'; end if;
    manual := p_selection->'manual';
    manual_value := (manual->>'value')::numeric;
    if jsonb_typeof(manual) is distinct from 'object' or manual->>'kind' is null or manual->>'kind' not in ('percent','fixed')
      or manual_value is null or manual_value<=0 or manual_value::text in ('NaN','Infinity','-Infinity')
      or (manual->>'kind'='percent' and manual_value>100)
      or nullif(trim(manual->>'reason'),'') is null then raise exception 'Manual discount needs a valid amount/type and reason'; end if;
    manual_amount := round(case when manual->>'kind'='percent' then (subtotal-offer_amount)*manual_value/100 else manual_value end,2);
    if manual_amount>subtotal-offer_amount then raise exception 'Manual discount exceeds the remaining bill'; end if;
  end if;
  return jsonb_build_object('subtotal',subtotal,'offerAmount',offer_amount,'manualAmount',manual_amount,
    'discountTotal',offer_amount+manual_amount,'total',subtotal-offer_amount-manual_amount,
    'offer',selected_offer,'manual',manual,'suggestions',suggestions,
    'loyalty',jsonb_build_object('orders',purchases,'spend',spent,'lastPurchase',last_purchase));
end;
$$;

create function public.apply_offline_discount(p_order_id text,p_selection jsonb,p_paid numeric,p_role text,p_actor text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  bill jsonb;
  quote jsonb;
  total numeric;
  paid numeric;
begin
  select data into bill from public.offline_orders where id=p_order_id for update;
  if not found then raise exception 'Order not found'; end if;
  perform pg_advisory_xact_lock(hashtextextended('offline-loyalty:' ||
    public.offline_customer_phone(coalesce(bill->>'phone',bill->>'customerPhone')),0));
  quote := public.offline_discount_quote(bill || jsonb_build_object('id',p_order_id),p_selection,p_role);
  total := (quote->>'total')::numeric;
  if p_selection ? 'expectedTotal' and (p_selection->>'expectedTotal')::numeric is distinct from total then
    raise exception 'Prices or discounts changed since checkout. Refresh the basket and review the new total before saving.';
  end if;
  paid := coalesce(p_paid,total);
  if paid<0 or paid>total or paid::text in ('NaN','Infinity','-Infinity') then raise exception 'Payment must be between zero and the discounted total'; end if;
  bill := bill || jsonb_build_object('subtotal',quote->'subtotal','discountTotal',quote->'discountTotal',
    'discount', (quote-'suggestions'-'loyalty') || jsonb_build_object('appliedBy',p_actor,'appliedAt',now()),
    'totalBill',total,'totalAmount',total,'advancePaid',paid,'paidAmount',paid,'balanceDue',total-paid,'balanceAmount',total-paid);
  if bill->>'orderType'='readymade' then bill:=bill || jsonb_build_object('status',case when paid=total then 'Paid' else 'Partial' end); end if;
  update public.offline_orders set data=bill where id=p_order_id;
  return bill;
end;
$$;

create function public.sell_offline_discounted(p_order_id uuid,p_store_id text,p_customer_name text,p_phone text,
  p_items jsonb,p_paid numeric,p_payment_mode text,p_performed_by text,p_customer_id text,p_selection jsonb,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare bill jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended(p_order_id::text,0));
  select data into bill from public.offline_orders where id=p_order_id::text for update;
  if found then
    if bill->>'storeId' is distinct from p_store_id then raise exception 'Sale ID already belongs to another store'; end if;
    return bill;
  end if;
  -- Revalidate prices and deduct every piece atomically, including free pieces.
  bill := public.master_offline_sell_readymades(p_order_id,p_store_id,p_customer_name,p_phone,p_items,0,p_payment_mode,p_performed_by,p_customer_id);
  return public.apply_offline_discount(p_order_id::text,p_selection,p_paid,p_role,p_performed_by);
end;
$$;

alter function public.save_offline_order(uuid,text,text,jsonb,text,text,text) rename to save_offline_order_before_discounts;
create function public.save_offline_order(p_request_id uuid,p_order_id text,p_action text,p_updates jsonb,p_expected text,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  previous jsonb;
  result jsonb;
  changes jsonb := p_updates-'discountSelection';
  request_data jsonb := jsonb_build_object('orderId',p_order_id,'action',p_action,'updates',p_updates,'expected',p_expected,'actor',p_actor,'role',p_role);
  saved public.offline_order_changes%rowtype;
  field text;
  gross numeric;
begin
  if p_updates ?| array['subtotal','discount','discountTotal'] then raise exception 'Discount totals are calculated by the server'; end if;
  if p_action<>'create' and p_updates ? 'discountSelection' then raise exception 'Discounts can only be applied at checkout'; end if;
  perform pg_advisory_xact_lock(hashtextextended('offline-order-request:' || p_request_id,0));
  select * into saved from public.offline_order_changes where request_id=p_request_id;
  if found then
    if saved.request is distinct from request_data then raise exception 'Request ID belongs to a different order change'; end if;
    return saved.after_data;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_order_id,0));
  select data into previous from public.offline_orders where id=p_order_id for update;
  if p_action='create' and p_updates ? 'discountSelection'
    and not (p_updates ? 'items') and jsonb_typeof(p_updates->'garments')='array' then
    select coalesce(sum(coalesce((garment->>'serviceCharge')::numeric,0)+coalesce((garment->>'addonCharges')::numeric,0)
      +coalesce((garment->>'fabricRevenue')::numeric,0)),0) into gross from jsonb_array_elements(p_updates->'garments') garment;
    changes:=changes || jsonb_build_object('totalBill',round(gross,2));
  end if;
  if coalesce((previous->>'discountTotal')::numeric,0)>0 and p_action='edit' then
    foreach field in array array['garments','garmentType','addons','serviceCharge','addonCharges','totalServiceCharge','totalAddonCharges','fabricId','fabricName','fabricMeters','fabricCostPerMeter','fabricSellPerMeter','fabricRevenue','customerFabricSaleId','items','totalBill'] loop
      if changes ? field then
        if changes->field is distinct from previous->field then raise exception 'Discounted bill prices and items are locked. Cancel and recreate to change charges; payments and workflow remain editable.'; end if;
        changes:=changes-field;
      end if;
    end loop;
    result:=public.save_offline_order_details(p_request_id,p_order_id,p_action,changes,p_expected,p_actor,p_role);
  else
    result:=public.save_offline_order_before_discounts(p_request_id,p_order_id,p_action,changes,p_expected,p_actor,p_role);
  end if;
  if p_action='create' and p_updates ? 'discountSelection' then
    result:=public.apply_offline_discount(p_order_id,p_updates->'discountSelection',coalesce((result->>'advancePaid')::numeric,0),p_role,p_actor);
  end if;
  update public.offline_order_changes set request=request_data,after_data=result where request_id=p_request_id;
  return result;
end;
$$;

revoke all on function public.offline_discount_quote(jsonb,jsonb,text) from public,anon,authenticated;
revoke all on function public.apply_offline_discount(text,jsonb,numeric,text,text) from public,anon,authenticated;
revoke all on function public.sell_offline_discounted(uuid,text,text,text,jsonb,numeric,text,text,text,jsonb,text) from public,anon,authenticated;
revoke all on function public.save_offline_order(uuid,text,text,jsonb,text,text,text) from public,anon,authenticated;
revoke all on function public.save_offline_order_before_discounts(uuid,text,text,jsonb,text,text,text) from public,anon,authenticated;
grant execute on function public.offline_discount_quote(jsonb,jsonb,text) to service_role;
grant execute on function public.sell_offline_discounted(uuid,text,text,text,jsonb,numeric,text,text,text,jsonb,text) to service_role;
grant execute on function public.save_offline_order(uuid,text,text,jsonb,text,text,text) to service_role;
commit;
