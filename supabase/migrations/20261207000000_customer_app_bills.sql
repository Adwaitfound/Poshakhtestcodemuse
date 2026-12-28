begin;
set local lock_timeout = '5s';

create table public.customer_app_intakes (
  ref text primary key,
  kind text not null check (kind in ('payment','quote')),
  amount bigint not null check (amount >= 0),
  intake jsonb not null,
  draft_id text,
  shopify_order_id text,
  shopify_order_name text,
  payment_id text unique,
  bill_ids jsonb,
  created_at timestamptz not null default now(),
  published_at timestamptz
);
alter table public.customer_app_intakes enable row level security;
revoke all on public.customer_app_intakes from public,anon,authenticated;
grant select,insert,update,delete on public.customer_app_intakes to service_role;

create function public.publish_customer_app_intake(p_ref text,p_draft_id text,p_shopify_id text,p_shopify_name text,p_payment_id text,p_amount bigint)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  intake public.customer_app_intakes%rowtype;
  customer_id text;
  phone text;
  customer_data jsonb;
  bill jsonb;
  bill_id text;
  ids jsonb := '[]'::jsonb;
  paid numeric;
  total numeric;
  payment_sum numeric := 0;
begin
  if p_amount is null or p_amount<0 then raise exception 'Verified payment amount required'; end if;
  select * into intake from public.customer_app_intakes where ref=p_ref for update;
  if not found then raise exception 'Customer app intake not found'; end if;
  if intake.draft_id is distinct from p_draft_id then raise exception 'Shopify draft does not match app intake'; end if;
  if intake.kind='payment' and (p_payment_id is null or p_shopify_id is null or p_amount is distinct from intake.amount) then
    raise exception 'Verified payment and Shopify order are required';
  end if;
  if intake.kind='quote' and (p_payment_id is not null or p_amount<>0) then raise exception 'Quote requests cannot record a payment'; end if;
  if intake.published_at is not null then
    if intake.payment_id is distinct from p_payment_id then raise exception 'App intake belongs to a different payment'; end if;
    return intake.bill_ids;
  end if;
  phone := public.offline_customer_phone(intake.intake->'customer'->>'phone');
  if phone='' or nullif(trim(intake.intake->'customer'->>'name'),'') is null then raise exception 'Verified customer required'; end if;
  perform pg_advisory_xact_lock(hashtextextended('offline-customer-phone:'||phone,0));
  select id into customer_id from public.offline_customers
    where public.offline_customer_phone(coalesce(data->>'phone',data->>'customerPhone'))=phone
    order by created_at,id limit 1 for update;
  if customer_id is null then
    customer_id := gen_random_uuid()::text;
    customer_data := jsonb_build_object('name',intake.intake->'customer'->>'name','phone',phone,
      'createdFromStore',intake.intake->>'storeId','storeTags',jsonb_build_array(intake.intake->>'storeId'),
      'source','customer-app','createdAt',now(),'profileRevision',1,'customerRevision',1,'revision',1);
    insert into public.offline_customers(id,data) values(customer_id,customer_data);
  end if;
  if jsonb_typeof(intake.intake->'bills') is distinct from 'array' or jsonb_array_length(intake.intake->'bills') not between 1 and 2 then
    raise exception 'App intake requires one or two bills';
  end if;
  for bill in select value from jsonb_array_elements(intake.intake->'bills') loop
    bill_id := (bill->>'id')::uuid::text;
    if bill->>'source' is distinct from 'customer-app' or bill->>'appOrderRef' is distinct from p_ref
      or bill->>'storeId' not in ('fc','br') or bill->>'billKind' not in ('product','tailoring') then raise exception 'Invalid app bill'; end if;
    total := (bill->>'totalBill')::numeric;
    paid := (bill->>'advancePaid')::numeric;
    if total is null or paid is null or total<0 or paid<0 or paid>total or total::text in ('NaN','Infinity','-Infinity')
      or paid::text in ('NaN','Infinity','-Infinity') then raise exception 'Invalid app bill amounts'; end if;
    payment_sum := payment_sum + paid;
    bill := bill || jsonb_build_object('customerId',customer_id,'shopifyDraftId',p_draft_id,
      'shopifyOrderId',p_shopify_id,'shopifyOrderName',p_shopify_name,'razorpayPaymentId',p_payment_id,
      'appIntakeKind',intake.kind,'updatedAt',now(),'paymentReceipts',
      case when paid>0 then jsonb_build_array(jsonb_build_object('amount',paid,'receivedAt',now(),'paymentMode','Razorpay','reference',p_payment_id))
        else '[]'::jsonb end);
    perform set_config('poshakh.unified_order',bill_id,true);
    insert into public.offline_orders(id,data) values(bill_id,bill);
    ids := ids || jsonb_build_array(bill_id);
  end loop;
  if round(payment_sum*100)<>p_amount then raise exception 'Split bill receipts do not match payment'; end if;
  perform set_config('poshakh.unified_order','',true);
  update public.customer_app_intakes set shopify_order_id=p_shopify_id,shopify_order_name=p_shopify_name,
    payment_id=p_payment_id,bill_ids=ids,published_at=now() where ref=p_ref;
  return ids;
end;
$$;
revoke all on function public.publish_customer_app_intake(text,text,text,text,text,bigint) from public,anon,authenticated;
grant execute on function public.publish_customer_app_intake(text,text,text,text,text,bigint) to service_role;

create function public.guard_customer_app_bill_financials()
returns trigger language plpgsql set search_path=public as $$
begin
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
create trigger c_customer_app_bill_financials before update of data on public.offline_orders
for each row execute function public.guard_customer_app_bill_financials();
revoke all on function public.guard_customer_app_bill_financials() from public,anon,authenticated,service_role;

notify pgrst,'reload schema';
commit;
