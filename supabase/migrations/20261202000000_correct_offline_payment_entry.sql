begin;
set local lock_timeout='5s';

do $migration$
declare original text; updated text;
begin
  original := pg_get_functiondef('public.guard_offline_order_business_dates()'::regprocedure);
  updated := replace(original,
    $old$        receipts := receipts || jsonb_build_array(jsonb_build_object('amount',delta,'receivedAt',clock_timestamp()));$old$,
    $new$        if delta < 0 and nullif(current_setting('poshakh.payment_correction',true),'') is not null
          and (current_setting('poshakh.payment_correction',true)::jsonb->>'orderId')=new.id then
          if delta is distinct from -((current_setting('poshakh.payment_correction',true)::jsonb->>'amount')::numeric) then
            raise exception 'Payment correction amount changed';
          end if;
          receipts := receipts || jsonb_build_array(jsonb_build_object('amount',delta,'receivedAt',clock_timestamp(),
            'correctionOf',(current_setting('poshakh.payment_correction',true)::jsonb->'receiptIndex'),
            'paymentMode',current_setting('poshakh.payment_correction',true)::jsonb->>'paymentMode',
            'reason',current_setting('poshakh.payment_correction',true)::jsonb->>'reason',
            'correctedBy',current_setting('poshakh.payment_correction',true)::jsonb->>'actor'));
        else
          receipts := receipts || jsonb_build_array(jsonb_build_object('amount',delta,'receivedAt',clock_timestamp()));
        end if;$new$);
  if updated=original then raise exception 'Cannot locate receipt append for correction'; end if;
  execute updated;
  original := pg_get_functiondef('public.stamp_offline_receipt_mode()'::regprocedure);
  updated := replace(original,
    $old$          else 'Unclassified' end$old$,
    $new$          else case when receipt ? 'correctionOf' then public.offline_finance_mode(receipt->>'paymentMode')
            else 'Unclassified' end end$new$);
  if updated=original then raise exception 'Cannot locate receipt mode stamping for correction'; end if;
  execute updated;
end;
$migration$;

create function public.correct_unified_payment_entry(p_request jsonb,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  request_id uuid := (p_request->>'requestId')::uuid;
  order_id text := (p_request->>'orderId')::uuid::text;
  request_data jsonb := jsonb_build_object('paymentCorrection',p_request,'actor',p_actor,'role',p_role);
  saved public.offline_order_changes%rowtype;
  previous jsonb; result jsonb; receipt jsonb; correction_index integer; amount numeric; paid numeric; total numeric; mode text;
  prior_guard text := current_setting('poshakh.unified_order',true);
  prior_correction text := current_setting('poshakh.payment_correction',true);
begin
  if p_role is null or p_role not in ('admin','owner') then raise exception 'Only administrators can correct payment entries'; end if;
  if request_id is null or order_id is null or nullif(trim(p_actor),'') is null
    or p_request->>'action' is distinct from 'correct_payment'
    or nullif(p_request->>'expectedRevision','') is null
    or jsonb_typeof(p_request->'receiptIndex') is distinct from 'number'
    or (p_request->>'receiptIndex') !~ '^[0-9]+$'
    or jsonb_typeof(p_request->'reason') is distinct from 'string'
    or length(trim(p_request->>'reason')) not between 3 and 1000
    or p_request->'mistakeConfirmed' is distinct from 'true'::jsonb
    or exists(select 1 from jsonb_object_keys(p_request) key where key not in
      ('action','requestId','orderId','expectedRevision','receiptIndex','reason','mistakeConfirmed')) then
    raise exception 'Select a receipt, give a reason and confirm this was an incorrect entry, not a refund';
  end if;
  correction_index := (p_request->>'receiptIndex')::integer;
  perform pg_advisory_xact_lock(hashtextextended('offline-order-request:'||request_id,0));
  select * into saved from public.offline_order_changes where offline_order_changes.request_id=request_id;
  if found then
    if saved.request is distinct from request_data then raise exception 'Request ID belongs to another order change'; end if;
    return saved.after_data;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(order_id,0));
  select data into previous from public.offline_orders where id=order_id for update;
  if previous is null or previous->'unifiedCheckout' is distinct from 'true'::jsonb then raise exception 'Unified order not found'; end if;
  if previous->>'status'='Cancelled' then raise exception 'Cancelled orders are read-only'; end if;
  if previous->>'checkoutRevision' is distinct from p_request->>'expectedRevision'
    and previous->>'updatedAt' is distinct from p_request->>'expectedRevision' then raise exception 'Order changed; reload before saving'; end if;
  if jsonb_typeof(previous->'paymentReceipts') is distinct from 'array' then raise exception 'Payment history is unavailable; reconcile before correcting'; end if;
  receipt := previous->'paymentReceipts'->correction_index;
  if receipt is null or jsonb_typeof(receipt->'amount') is distinct from 'number'
    or (receipt->>'amount')::numeric <= 0 then raise exception 'Choose a recorded payment'; end if;
  if exists(select 1 from jsonb_array_elements(previous->'paymentReceipts') r
    where jsonb_typeof(r->'amount')='number' and (r->>'amount')::numeric < 0 and not (r ? 'correctionOf')) then
    raise exception 'This order has refunds or unlinked reversals; reconcile payment history before correcting an entry';
  end if;
  if exists(select 1 from jsonb_array_elements(previous->'paymentReceipts') r
    where r->'correctionOf'=to_jsonb(correction_index)) then raise exception 'This payment entry was already corrected'; end if;
  amount := (receipt->>'amount')::numeric;
  paid := coalesce((previous->>'advancePaid')::numeric,(previous->>'paidAmount')::numeric,0);
  total := coalesce((previous->>'totalBill')::numeric,(previous->>'totalAmount')::numeric,0);
  if amount > paid then raise exception 'Payment exceeds the recorded net paid; reconcile before correcting'; end if;
  mode := coalesce((select m.payment_mode from public.offline_receipt_modes m
    where m.order_id=order_id and m.receipt_index=correction_index and m.amount=amount
      and m.received_at is not distinct from receipt->>'receivedAt'), public.offline_finance_mode(receipt->>'paymentMode'));
  if mode is null or mode='Unclassified' then raise exception 'Verify the payment method in finance before correcting this entry'; end if;
  result := previous || jsonb_build_object('advancePaid',paid-amount,'paidAmount',paid-amount,
    'balanceDue',total-paid+amount,'balanceAmount',total-paid+amount,'updatedAt',clock_timestamp());
  if previous->>'status'='Paid' and jsonb_array_length(coalesce(previous->'garments','[]'::jsonb))=0 then
    result := result || '{"status":"Taken"}'::jsonb;
  end if;
  result := public.unified_order_snapshot(result);
  perform set_config('poshakh.unified_order',order_id,true);
  perform set_config('poshakh.payment_correction',jsonb_build_object('orderId',order_id,'receiptIndex',correction_index,
    'amount',amount,'paymentMode',mode,'reason',trim(p_request->>'reason'),'actor',p_actor)::text,true);
  update public.offline_orders set data=result where id=order_id;
  insert into public.offline_order_changes values(request_id,order_id,'unified_payment_correction',p_actor,p_role,request_data,previous,result,now());
  select after_data into result from public.offline_order_changes where offline_order_changes.request_id=request_id;
  perform set_config('poshakh.payment_correction',coalesce(prior_correction,''),true);
  perform set_config('poshakh.unified_order',coalesce(prior_guard,''),true);
  return result;
end;
$$;
revoke all on function public.correct_unified_payment_entry(jsonb,text,text) from public,anon,authenticated;
grant execute on function public.correct_unified_payment_entry(jsonb,text,text) to service_role;
commit;
