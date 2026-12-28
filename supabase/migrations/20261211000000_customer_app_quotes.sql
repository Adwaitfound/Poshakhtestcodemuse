begin;
set local lock_timeout = '5s';

-- Customer App quote requests: staff send a quote from the backend, the customer pays fabric + 20% tailoring deposit in the app,
-- and the quote bills become normal paid Customer App bills. Only this function may change their finances.
create or replace function public.guard_customer_app_bill_financials()
returns trigger language plpgsql set search_path=public as $$
begin
  if old.data->>'source'='customer-app'
    and old.data->>'appIntakeKind'='quote' and new.data->>'appIntakeKind'='payment'
    and current_setting('poshakh.app_quote_payment',true) = old.data->>'appOrderRef'
    and (new.data->>'appOrderRef') is not distinct from (old.data->>'appOrderRef')
    and (new.data->>'billKind') is not distinct from (old.data->>'billKind')
    and (new.data->>'customerId') is not distinct from (old.data->>'customerId') then
    return new;
  end if;
  if old.data->>'source'='customer-app' and (
    (new.data->>'source') is distinct from (old.data->>'source')
    or (new.data->>'appOrderRef') is distinct from (old.data->>'appOrderRef')
    or (new.data->>'appIntakeKind') is distinct from (old.data->>'appIntakeKind')
    or (new.data->>'billKind') is distinct from (old.data->>'billKind')
    or (new.data->>'customerId') is distinct from (old.data->>'customerId')
    or (new.data->'totalBill') is distinct from (old.data->'totalBill')
    or (new.data->'advancePaid') is distinct from (old.data->'advancePaid')
    or (new.data->'discountTotal') is distinct from (old.data->'discountTotal')
    or (new.data->'refundedAmount') is distinct from (old.data->'refundedAmount')
    or (new.data->>'status'='Cancelled' and old.data->>'status'<>'Cancelled')
  ) then raise exception 'Customer App finances must be reconciled with Shopify / Razorpay; no store payment or sale was changed'; end if;
  return new;
end;
$$;
revoke all on function public.guard_customer_app_bill_financials() from public,anon,authenticated,service_role;

create or replace function public.send_customer_app_quote(p_ref text, p_quote jsonb)
returns integer language plpgsql security definer set search_path=public as $$
declare
  row record;
  updated integer := 0;
begin
  if jsonb_typeof(p_quote) is distinct from 'object' or coalesce((p_quote->>'fabric')::numeric,-1) < 0
    or coalesce((p_quote->>'tailoring')::numeric,-1) < 0 or coalesce((p_quote->>'deposit')::numeric,-1) < 0
    or coalesce((p_quote->>'dueNowPaise')::bigint,0) < 100 then raise exception 'Invalid quote'; end if;
  for row in select id, data from public.offline_orders
    where data->>'source'='customer-app' and data->>'appOrderRef'=p_ref order by id for update loop
    if row.data->>'appIntakeKind' is distinct from 'quote' then raise exception 'This quote has already been paid'; end if;
    if row.data->>'status'='Cancelled' then raise exception 'This quote request was cancelled'; end if;
    perform set_config('poshakh.unified_order',row.id,true);
    perform set_config('poshakh.tailoring_stage_write',row.id,true);
    update public.offline_orders set data = data || jsonb_build_object('quote',p_quote,'status','Quote sent',
      'checkoutRevision',coalesce((data->>'checkoutRevision')::int,1)+1,'updatedAt',now()) where id=row.id;
    updated := updated + 1;
  end loop;
  perform set_config('poshakh.unified_order','',true);
  perform set_config('poshakh.tailoring_stage_write','',true);
  if updated = 0 then raise exception 'Quote request not found'; end if;
  return updated;
end;
$$;
revoke all on function public.send_customer_app_quote(text,jsonb) from public,anon,authenticated;
grant execute on function public.send_customer_app_quote(text,jsonb) to service_role;

create or replace function public.pay_customer_app_quote(p_ref text,p_draft_id text,p_shopify_id text,p_shopify_name text,p_payment_id text,p_amount bigint)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  intake public.customer_app_intakes%rowtype;
  row record;
  quote jsonb;
  fabric numeric;
  tailoring numeric;
  deposit numeric;
  has_product boolean;
  total numeric;
  paid numeric;
  units numeric;
  jobs integer;
  ids jsonb := '[]'::jsonb;
begin
  select * into intake from public.customer_app_intakes where ref=p_ref for update;
  if not found then raise exception 'Customer app intake not found'; end if;
  if intake.draft_id is distinct from p_draft_id then raise exception 'Shopify draft does not match app intake'; end if;
  if intake.kind='payment' then
    if intake.payment_id is distinct from p_payment_id then raise exception 'Quote was paid by a different payment'; end if;
    return intake.bill_ids;
  end if;
  select data->'quote' into quote from public.offline_orders
    where data->>'source'='customer-app' and data->>'appOrderRef'=p_ref and data ? 'quote' order by id limit 1;
  if quote is null then raise exception 'No quote has been sent for this request'; end if;
  if (quote->>'dueNowPaise')::bigint is distinct from p_amount then raise exception 'Payment does not match the quote'; end if;
  fabric := (quote->>'fabric')::numeric; tailoring := (quote->>'tailoring')::numeric; deposit := (quote->>'deposit')::numeric;
  select exists(select 1 from public.offline_orders where data->>'source'='customer-app' and data->>'appOrderRef'=p_ref and data->>'billKind'='product') into has_product;
  perform set_config('poshakh.app_quote_payment',p_ref,true);
  for row in select id, data from public.offline_orders
    where data->>'source'='customer-app' and data->>'appOrderRef'=p_ref order by id for update loop
    if row.data->>'billKind'='product' then total := fabric; paid := fabric;
    else total := tailoring + case when has_product then 0 else fabric end; paid := deposit + case when has_product then 0 else fabric end; end if;
    select coalesce(sum((item->>'qty')::numeric),0) into units from jsonb_array_elements(coalesce(row.data->'items','[]'::jsonb)) item;
    jobs := jsonb_array_length(coalesce(row.data->'garments','[]'::jsonb));
    perform set_config('poshakh.unified_order',row.id,true);
    perform set_config('poshakh.tailoring_stage_write',row.id,true);
    update public.offline_orders set data = data || jsonb_build_object(
      'appIntakeKind','payment','paymentMode','Razorpay','status',case when row.data->>'billKind'='product' then 'Paid' else 'Taken' end,
      'subtotal',total,'totalBill',total,'totalAmount',total,'advancePaid',paid,'paidAmount',paid,'balanceDue',total-paid,'balanceAmount',total-paid,
      'items',case when row.data->>'billKind'='product' and units>0 then (select jsonb_agg(item || jsonb_build_object('price',round(fabric/units,2)))
        from jsonb_array_elements(row.data->'items') item) else coalesce(row.data->'items','[]'::jsonb) end,
      'garments',case when jobs>0 then (select jsonb_agg(job || jsonb_build_object('serviceCharge',round(tailoring/jobs,2),'addonCharges',0))
        from jsonb_array_elements(row.data->'garments') job) else coalesce(row.data->'garments','[]'::jsonb) end,
      'quote',quote || jsonb_build_object('paidAt',now()),'shopifyOrderId',p_shopify_id,'shopifyOrderName',p_shopify_name,'razorpayPaymentId',p_payment_id,
      'paymentReceipts',case when paid>0 then jsonb_build_array(jsonb_build_object('amount',paid,'receivedAt',now(),'paymentMode','Razorpay','reference',p_payment_id)) else '[]'::jsonb end,
      'checkoutRevision',coalesce((data->>'checkoutRevision')::int,1)+1,'updatedAt',now()) where id=row.id;
    ids := ids || jsonb_build_array(row.id);
  end loop;
  perform set_config('poshakh.unified_order','',true);
  perform set_config('poshakh.app_quote_payment','',true);
  perform set_config('poshakh.tailoring_stage_write','',true);
  update public.customer_app_intakes set kind='payment',amount=p_amount,payment_id=p_payment_id,shopify_order_id=p_shopify_id,
    shopify_order_name=p_shopify_name,bill_ids=ids where ref=p_ref;
  return ids;
end;
$$;
revoke all on function public.pay_customer_app_quote(text,text,text,text,text,bigint) from public,anon,authenticated;
grant execute on function public.pay_customer_app_quote(text,text,text,text,text,bigint) to service_role;

notify pgrst,'reload schema';
commit;
