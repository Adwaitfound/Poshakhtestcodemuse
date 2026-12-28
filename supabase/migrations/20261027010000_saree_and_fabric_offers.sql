begin;
set local lock_timeout = '5s';
do $$
declare rule record;
begin
  for rule in select conname from pg_constraint
    where conrelid='public.offline_discount_offers'::regclass and contype='c'
      and position('''kind''' in pg_get_constraintdef(oid))>0 loop
    execute format('alter table public.offline_discount_offers drop constraint %I',rule.conname);
  end loop;
end;
$$;
alter table public.offline_discount_offers add constraint offline_discount_offer_kind
  check (data->>'kind' in ('percent','fixed','buy2get1','saree1get1','buy3get1'));

create or replace function public.offline_promotion_savings(p_order jsonb,p_kind text)
returns numeric language plpgsql stable security definer set search_path=public as $$
declare
  line jsonb;
  units integer;
  price numeric;
  qty numeric;
  category text;
  product_id text;
  fabric boolean;
  prices numeric[] := '{}';
  group_size integer := case p_kind when 'saree1get1' then 2 when 'buy3get1' then 4 else 3 end;
  result numeric;
  lines jsonb := coalesce(p_order->'items','[]');
  garment jsonb;
  metres numeric;
  revenue numeric;
begin
  if p_kind='buy3get1' then
    -- Garment fabricRevenue is an aggregate at the root; use garment lines once.
    for garment in select value from jsonb_array_elements(coalesce(p_order->'garments','[]')) loop
      metres:=coalesce(nullif(garment->>'fabricMeters','')::numeric,0);
      revenue:=coalesce(nullif(garment->>'fabricRevenue','')::numeric,0);
      if metres>0 and revenue>0 then
        lines:=lines || jsonb_build_array(jsonb_build_object('qty',metres,'price',revenue/metres,'unitType','fabric_roll'));
      end if;
    end loop;
    if jsonb_array_length(coalesce(p_order->'garments','[]'))=0 then
      metres:=coalesce(nullif(p_order->>'fabricMeters','')::numeric,0);
      revenue:=coalesce(nullif(p_order->>'fabricRevenue','')::numeric,0);
      if metres>0 and revenue>0 then
        lines:=lines || jsonb_build_array(jsonb_build_object('qty',metres,'price',revenue/metres,'unitType','fabric_roll'));
      end if;
    end if;
  end if;
  for line in select value from jsonb_array_elements(lines) loop
    if line ? 'lineType' then continue; end if;
    qty:=coalesce((line->>'qty')::numeric,0);
    price:=coalesce((line->>'price')::numeric,0);
    if qty<=0 or qty>10000 or price<0 or qty::text in ('NaN','Infinity','-Infinity')
      or price::text in ('NaN','Infinity','-Infinity') then raise exception 'Invalid promotion quantities or prices'; end if;
    fabric:=coalesce(line->>'unitType','') in ('fabric_roll','fabric_cut','fabric');
    if fabric then
      if p_kind<>'buy3get1' or mod(qty,2.5)<>0 then continue; end if;
      units:=(qty/2.5)::integer;
      price:=price*2.5;
    else
      if qty<>trunc(qty) then continue; end if;
      units:=qty::integer;
    end if;
    if p_kind='saree1get1' then
      category:=null;
      product_id:=coalesce(line->>'productId',regexp_replace(line->>'stockId','^(fc_fab:|online_outfit:)',''));
      if line->>'stockId' like 'online_outfit:%' then
        select lower(trim(type)) into category from public.fabrics where id::text=product_id;
      else
        select lower(trim(data->>'itemType')) into category from public.fc_fabrics
          where store_id=p_order->>'storeId' and (id::text=product_id or data->>'sourceFabricId'=product_id)
          order by created_at limit 1;
      end if;
      if category is null or category not in ('saree','sarees','sari','saris') then continue; end if;
    end if;
    prices:=prices || array_fill(price,array[units]);
  end loop;
  select coalesce(sum(amount),0) into result from (
    select amount from unnest(prices) amount order by amount limit cardinality(prices)/group_size
  ) cheapest;
  return result;
end;
$$;

create or replace function public.offline_discount_quote(p_order jsonb,p_selection jsonb,p_role text)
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
  manual_value numeric;
  piece_savings numeric;
  saree_savings numeric;
  mixed_savings numeric;
begin
  if p_role is null or p_role not in ('admin','owner','fc','staff','employee') then raise exception 'Offline access required'; end if;
  if subtotal<0 or subtotal::text in ('NaN','Infinity','-Infinity') or p_order->>'storeId' not in ('fc','br') then raise exception 'Invalid basket'; end if;
  if jsonb_typeof(p_selection) is distinct from 'object' then raise exception 'Invalid discount selection'; end if;
  if length(customer_phone)>=10 then
    select count(*),coalesce(sum(greatest(coalesce((data->>'totalBill')::numeric,(data->>'totalAmount')::numeric,0)
      -coalesce((data->>'refundedAmount')::numeric,0),0)),0),max(coalesce(nullif(data->>'createdAt','')::timestamptz,created_at))
      into purchases,spent,last_purchase from public.offline_orders
      where public.offline_customer_phone(coalesce(data->>'phone',data->>'customerPhone'))=customer_phone
        and id is distinct from p_order->>'id' and data->>'status' in ('Paid','Delivered') and data->>'storeId' in ('fc','br');
  end if;
  piece_savings:=public.offline_promotion_savings(p_order,'buy2get1');
  saree_savings:=public.offline_promotion_savings(p_order,'saree1get1');
  mixed_savings:=public.offline_promotion_savings(p_order,'buy3get1');
  for candidate in select id,data from public.offline_discount_offers where (data->>'active')::boolean order by id loop
    offer := candidate.data || jsonb_build_object('id',candidate.id);
    if not (offer->'storeIds' ? (p_order->>'storeId'))
      or (nullif(offer->>'startsAt','')::timestamptz>now()) or (nullif(offer->>'endsAt','')::timestamptz<=now())
      or subtotal<coalesce((offer->>'minSubtotal')::numeric,0)
      or purchases<coalesce((offer->>'minOrders')::integer,0) or spent<coalesce((offer->>'minSpend')::numeric,0)
      or (offer->>'audience'<>'all' and length(customer_phone)<10)
      or (offer->>'audience'='first' and purchases<>0) or (offer->>'audience'='repeat' and purchases<1)
      or (offer->>'audience'='vip' and purchases<1)
      or (offer->>'audience'='winback' and (last_purchase is null or last_purchase>now()-make_interval(days=>(offer->>'inactiveDays')::integer)))
      then continue; end if;
    amount := case offer->>'kind' when 'percent' then subtotal*(offer->>'value')::numeric/100
      when 'fixed' then (offer->>'value')::numeric when 'buy2get1' then piece_savings
      when 'saree1get1' then saree_savings when 'buy3get1' then mixed_savings else 0 end;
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
revoke all on function public.offline_promotion_savings(jsonb,text) from public,anon,authenticated;
revoke all on function public.offline_discount_quote(jsonb,jsonb,text) from public,anon,authenticated;
grant execute on function public.offline_discount_quote(jsonb,jsonb,text) to service_role;
commit;
