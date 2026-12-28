begin;
set local lock_timeout = '5s';

alter table public.customer_app_intakes add column uk_checkout jsonb;
create unique index customer_app_uk_request on public.customer_app_intakes ((intake->>'requestId'))
  where intake->>'market'='GB';
create unique index offline_customers_uk_account on public.offline_customers ((data->>'appUkCustomerId'))
  where data->>'appUkCustomerId' is not null;

-- A communication phone must never merge an email-authenticated UK account with an Indian customer.
create function public.publish_uk_customer_app_intake(p_ref text,p_draft_id text)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  intake public.customer_app_intakes%rowtype;
  account_id text;
  customer_id text;
  customer_data jsonb;
  bill jsonb;
  job jsonb;
  fields jsonb;
  garment text;
  bill_id text;
  ids jsonb := '[]'::jsonb;
begin
  select * into intake from public.customer_app_intakes where ref=p_ref for update;
  if not found or intake.intake->>'market' is distinct from 'GB' or intake.kind<>'quote' or intake.amount<>0
    or intake.draft_id is distinct from p_draft_id then raise exception 'Invalid UK request'; end if;
  if intake.published_at is not null then return intake.bill_ids; end if;
  account_id := intake.intake->'customer'->>'accountId';
  if account_id is null or account_id !~ '^gid://shopify/Customer/[0-9]+$'
    or nullif(trim(intake.intake->'customer'->>'email'),'') is null
    or nullif(trim(intake.intake->'customer'->>'name'),'') is null then raise exception 'Verified UK account required'; end if;
  perform pg_advisory_xact_lock(hashtextextended('uk-shopify-customer:'||account_id,0));
  select id,data into customer_id,customer_data from public.offline_customers where data->>'appUkCustomerId'=account_id for update;
  if customer_id is null then
    customer_id := gen_random_uuid()::text;
    customer_data := jsonb_build_object('name',intake.intake->'customer'->>'name','phone','',
      'communicationPhone',intake.intake->'customer'->>'phone','phoneVerified',false,
      'email',intake.intake->'customer'->>'email','appUkCustomerId',account_id,'appMarket','GB',
      'createdFromStore','br','storeTags',jsonb_build_array('br'),'source','customer-app',
      'createdAt',now(),'profileRevision',1,'customerRevision',1,'revision',1);
    insert into public.offline_customers(id,data) values(customer_id,customer_data);
  end if;
  if jsonb_typeof(intake.intake->'bills') is distinct from 'array' or jsonb_array_length(intake.intake->'bills') not between 1 and 2 then
    raise exception 'UK request requires one or two bills'; end if;
  for bill in select value from jsonb_array_elements(intake.intake->'bills') loop
    bill_id := (bill->>'id')::uuid::text;
    if bill->>'source' is distinct from 'customer-app' or bill->>'appOrderRef' is distinct from p_ref
      or bill->>'storeId' is distinct from 'br' or bill->>'billKind' not in ('product','tailoring')
      or coalesce((bill->>'totalBill')::numeric,-1)<>0 or coalesce((bill->>'advancePaid')::numeric,-1)<>0 then raise exception 'Invalid UK quote bill'; end if;
    bill := bill || jsonb_build_object('customerId',customer_id,'shopifyDraftId',p_draft_id,'appIntakeKind','quote',
      'appMarket','GB','appUkCustomerId',account_id,'appCustomerEmail',intake.intake->'customer'->>'email',
      'paymentReceipts','[]'::jsonb,'updatedAt',now());
    perform set_config('poshakh.unified_order',bill_id,true);
    insert into public.offline_orders(id,data) values(bill_id,bill);
    ids := ids || jsonb_build_array(bill_id);
    for job in select value from jsonb_array_elements(coalesce(bill->'garments','[]'::jsonb)) loop
      garment := left(nullif(trim(job->>'type'),''),60);
      if garment is not null and jsonb_typeof(job->'measurements')='object' and job->>'measurementUnit' in ('in','cm') then
        select jsonb_object_agg(left(key,40),trim(value)) into fields from (
          select key,value from jsonb_each_text(job->'measurements')
          where trim(value) ~ '^\d{1,3}(\.\d{1,2})?$' and trim(value)::numeric>0 order by key limit 40) entries;
        if fields is not null then
          customer_data := customer_data || jsonb_build_object('appMeasurementsByGarment',
            coalesce(customer_data->'appMeasurementsByGarment','{}'::jsonb) || jsonb_build_object(garment,jsonb_build_object(
              'garmentType',garment,'measurements',fields,'measurementUnit',job->>'measurementUnit',
              'savedAt',now(),'source','customer-app','appOrderRef',p_ref)),'updatedAt',now());
        end if;
      end if;
    end loop;
  end loop;
  update public.offline_customers set data=customer_data where id=customer_id;
  perform set_config('poshakh.unified_order','',true);
  update public.customer_app_intakes set bill_ids=ids,published_at=now() where ref=p_ref;
  return ids;
end;
$$;

create function public.send_uk_customer_app_quote(p_ref text,p_quote jsonb)
returns integer language plpgsql security definer set search_path=public as $$
declare saved public.customer_app_intakes%rowtype;
begin
  select * into saved from public.customer_app_intakes where ref=p_ref for update;
  if not found or saved.intake->>'market' is distinct from 'GB' then raise exception 'UK request not found'; end if;
  if saved.uk_checkout is not null then raise exception 'Checkout has started. Resolve the Shopify checkout before changing this quote'; end if;
  if p_quote->'uk'->>'currency' is distinct from 'GBP' or coalesce((p_quote->'uk'->>'dueNow')::numeric,0)<0.01 then raise exception 'GBP quote required'; end if;
  return public.send_customer_app_quote(p_ref,p_quote);
end;
$$;

-- Freeze the accepted quote before creating a payable Shopify invoice. Retrying uses the same draft and price.
create function public.lock_uk_customer_app_quote(p_ref text,p_customer_id text)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare saved public.customer_app_intakes%rowtype; row record; quote jsonb;
begin
  select * into saved from public.customer_app_intakes where ref=p_ref for update;
  if not found or saved.intake->>'market' is distinct from 'GB'
    or saved.intake->'customer'->>'accountId' is distinct from p_customer_id then raise exception 'Request not found'; end if;
  if saved.kind<>'quote' then raise exception 'This quote is already paid'; end if;
  for row in select data from public.offline_orders where data->>'source'='customer-app' and data->>'appOrderRef'=p_ref order by id for update loop
    if row.data->>'status'='Cancelled' then raise exception 'This request was cancelled'; end if;
    if row.data ? 'quote' then quote := row.data->'quote'; end if;
  end loop;
  if quote->'uk'->>'currency' is distinct from 'GBP' then raise exception 'The designer has not sent a GBP quote yet'; end if;
  if saved.uk_checkout is null then
    saved.uk_checkout := jsonb_build_object('quote',quote,'startedAt',now());
    update public.customer_app_intakes set uk_checkout=saved.uk_checkout where ref=p_ref;
  end if;
  return saved.uk_checkout || jsonb_build_object('draftId',saved.draft_id);
end;
$$;

create function public.cancel_uk_customer_app_quote(p_ref text,p_reason text,p_by text,p_customer_id text default null)
returns integer language plpgsql security definer set search_path=public as $$
declare saved public.customer_app_intakes%rowtype;
begin
  select * into saved from public.customer_app_intakes where ref=p_ref for update;
  if not found or saved.intake->>'market' is distinct from 'GB'
    or (p_customer_id is not null and saved.intake->'customer'->>'accountId' is distinct from p_customer_id) then raise exception 'Request not found'; end if;
  if saved.uk_checkout is not null then raise exception 'Checkout has started. Contact the design team to resolve the Shopify checkout'; end if;
  return public.cancel_customer_app_quote(p_ref,p_reason,p_by,null);
end;
$$;

-- GBP pence are verified separately. Existing bill totals/receipts remain INR (the Indian base price x3).
create function public.pay_uk_customer_app_quote(p_ref text,p_draft_id text,p_shopify_id text,p_shopify_name text,p_amount bigint)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare saved public.customer_app_intakes%rowtype; quote jsonb; row record; ids jsonb; payment_id text := 'shopify:'||p_shopify_id;
begin
  select * into saved from public.customer_app_intakes where ref=p_ref for update;
  if not found or saved.intake->>'market' is distinct from 'GB' or saved.draft_id is distinct from p_draft_id
    or p_shopify_id is null or p_shopify_id !~ '^gid://shopify/Order/[0-9]+$' then raise exception 'UK payment does not match request'; end if;
  if saved.kind='payment' then
    if saved.payment_id is distinct from payment_id then raise exception 'Different UK payment already recorded'; end if;
    return saved.bill_ids;
  end if;
  quote := saved.uk_checkout->'quote';
  if quote->'uk'->>'currency' is distinct from 'GBP' or p_amount is null
    or round((quote->'uk'->>'dueNow')::numeric*100) is distinct from p_amount then raise exception 'GBP payment does not match locked quote'; end if;
  for row in select id,data from public.offline_orders where data->>'source'='customer-app' and data->>'appOrderRef'=p_ref order by id for update loop
    if row.data->>'status'='Cancelled' or row.data->'quote' is distinct from quote then raise exception 'Quote changed or was cancelled'; end if;
  end loop;
  ids := public.pay_customer_app_quote(p_ref,p_draft_id,p_shopify_id,p_shopify_name,payment_id,(quote->>'dueNowPaise')::bigint);
  for row in select id,data from public.offline_orders where data->>'source'='customer-app' and data->>'appOrderRef'=p_ref order by id for update loop
    perform set_config('poshakh.unified_order',row.id,true);
    perform set_config('poshakh.tailoring_stage_write',row.id,true);
    update public.offline_orders set data=(data-'razorpayPaymentId') || jsonb_build_object('paymentMode','Shopify',
      'appPaymentCurrency','GBP','appPaymentPence',p_amount,'appLedgerCurrency','INR','appPaymentRate',quote->'uk'->'rate','shopifyPaymentReference',payment_id,
      'paymentReceipts',case when (data->>'advancePaid')::numeric>0 then jsonb_build_array(jsonb_build_object(
        'amount',(data->>'advancePaid')::numeric,'receivedAt',now(),'paymentMode','Shopify','reference',payment_id)) else '[]'::jsonb end) where id=row.id;
  end loop;
  perform set_config('poshakh.unified_order','',true);
  perform set_config('poshakh.tailoring_stage_write','',true);
  update public.customer_app_intakes set amount=p_amount where ref=p_ref;
  return ids;
end;
$$;

revoke all on function public.publish_uk_customer_app_intake(text,text),public.send_uk_customer_app_quote(text,jsonb),
  public.lock_uk_customer_app_quote(text,text),public.cancel_uk_customer_app_quote(text,text,text,text),
  public.pay_uk_customer_app_quote(text,text,text,text,bigint) from public,anon,authenticated;
grant execute on function public.publish_uk_customer_app_intake(text,text),public.send_uk_customer_app_quote(text,jsonb),
  public.lock_uk_customer_app_quote(text,text),public.cancel_uk_customer_app_quote(text,text,text,text),
  public.pay_uk_customer_app_quote(text,text,text,text,bigint) to service_role;

notify pgrst,'reload schema';
commit;
