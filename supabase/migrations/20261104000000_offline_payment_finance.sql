begin;
set local lock_timeout = '5s';

create function public.offline_finance_mode(p_mode text) returns text
language sql immutable set search_path=public as $$
  select case lower(trim(p_mode))
    when 'cash' then 'Cash' when 'upi' then 'UPI' when 'card' then 'Card'
    when 'bank transfer' then 'Bank Transfer' else 'Unclassified' end;
$$;

-- Extend only newly appended receipts. Existing history stays byte-for-byte intact.
create function public.stamp_offline_receipt_mode() returns trigger
language plpgsql set search_path=public as $$
declare opening integer := 0; result jsonb := '[]'; receipt jsonb; idx integer := 0;
begin
  if tg_op='UPDATE' and jsonb_typeof(old.data->'paymentReceipts')='array' then
    opening := jsonb_array_length(old.data->'paymentReceipts');
  elsif tg_op='UPDATE' then
    opening := jsonb_array_length(public.offline_order_historical_receipts(old.id,old.data,old.created_at));
  end if;
  for receipt in select value from jsonb_array_elements(new.data->'paymentReceipts') loop
    if idx>=opening then
      receipt := receipt || jsonb_build_object('paymentMode',
        case when (receipt->>'amount')::numeric>0
          then public.offline_finance_mode(new.data->>'paymentMode') else 'Unclassified' end);
    end if;
    result := result || jsonb_build_array(receipt);
    idx := idx+1;
  end loop;
  new.data := new.data || jsonb_build_object('paymentReceipts',result);
  return new;
end;
$$;
create trigger b_offline_receipt_payment_mode before insert or update of data on public.offline_orders
for each row execute function public.stamp_offline_receipt_mode();

create table public.offline_receipt_modes (
  order_id text not null references public.offline_orders(id),
  receipt_index integer not null check(receipt_index>=0),
  amount numeric(14,2) not null,
  received_at text,
  payment_mode text not null check(payment_mode in ('Cash','UPI','Card','Bank Transfer')),
  request_id uuid not null unique,
  confirmed_by text not null,
  confirmed_at timestamptz not null default clock_timestamp(),
  primary key(order_id,receipt_index)
);
create table public.offline_bank_settlements (
  id uuid primary key,
  store_id text not null check(store_id in ('fc','br')),
  payment_mode text not null check(payment_mode in ('UPI','Card','Bank Transfer')),
  gross_amount numeric(14,2) not null check(gross_amount>0),
  bank_amount numeric(14,2) not null check(bank_amount>0 and bank_amount<=gross_amount),
  settled_date date not null,
  reference text not null,
  notes text not null default '',
  recorded_by text not null,
  created_at timestamptz not null default clock_timestamp(),
  voided_at timestamptz,
  void_reason text,
  voided_by text
);
create index offline_bank_settlement_store_mode on public.offline_bank_settlements(store_id,payment_mode);
create unique index offline_bank_settlement_reference on public.offline_bank_settlements(store_id,payment_mode,lower(trim(reference)))
  where voided_at is null;
create table public.offline_finance_requests (
  request_id uuid primary key,
  request jsonb not null,
  result jsonb not null,
  created_at timestamptz not null default clock_timestamp()
);
alter table public.offline_receipt_modes enable row level security;
alter table public.offline_bank_settlements enable row level security;
alter table public.offline_finance_requests enable row level security;
revoke all on public.offline_receipt_modes,public.offline_bank_settlements,public.offline_finance_requests from anon,authenticated;

create function public.offline_finance_receipts(p_store text)
returns table(order_id text,receipt_index integer,order_number text,customer_name text,amount numeric,received_at text,payment_mode text)
language sql stable set search_path=public as $$
  select o.id,(r.ordinality-1)::integer,o.data->>'orderNumber',o.data->>'customerName',
    (r.value->>'amount')::numeric,r.value->>'receivedAt',
    coalesce(m.payment_mode,public.offline_finance_mode(r.value->>'paymentMode'))
  from public.offline_orders o
  cross join lateral jsonb_array_elements(coalesce(o.data->'paymentReceipts',
    jsonb_build_array(jsonb_build_object('amount',public.offline_order_net_paid(o.data),'receivedAt',null)))) with ordinality r
  left join public.offline_receipt_modes m on m.order_id=o.id and m.receipt_index=r.ordinality-1
    and m.amount=(r.value->>'amount')::numeric and m.received_at is not distinct from r.value->>'receivedAt'
  where coalesce(o.data->>'storeId','fc')=p_store and (r.value->>'amount')::numeric<>0;
$$;

create function public.offline_payment_finance_report(p_store text,p_start date,p_end date)
returns jsonb language plpgsql security definer set search_path=public as $$
declare receipts jsonb; balances jsonb; settlements jsonb; unknown_amount numeric; undated numeric;
begin
  if p_store not in ('fc','br') or p_start is null or p_end is null or p_end<p_start then raise exception 'Choose a valid store and date range'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('orderId',order_id,'receiptIndex',receipt_index,
    'orderNumber',order_number,'customerName',customer_name,'amount',amount,'receivedAt',received_at,'paymentMode',payment_mode)
    order by received_at desc,order_id,receipt_index),'[]') into receipts
    from public.offline_finance_receipts(p_store)
    where received_at is not null and (received_at::timestamptz at time zone 'Asia/Kolkata')::date between p_start and p_end;
  select coalesce(sum(abs(amount)) filter(where received_at is not null and payment_mode='Unclassified'),0),
    coalesce(sum(abs(amount)) filter(where received_at is null),0) into unknown_amount,undated
    from public.offline_finance_receipts(p_store);
  select jsonb_agg(jsonb_build_object('paymentMode',mode,'netCollected',net,'settled',settled,'outstanding',net-settled))
    into balances from (
      select mode,coalesce((select sum(amount) from public.offline_finance_receipts(p_store) r
        where r.payment_mode=mode and r.received_at is not null),0) net,
        coalesce((select sum(gross_amount) from public.offline_bank_settlements s
          where s.store_id=p_store and s.payment_mode=mode and s.voided_at is null),0) settled
      from unnest(array['UPI','Card','Bank Transfer']) mode
    ) totals;
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'paymentMode',payment_mode,'grossAmount',gross_amount,
    'bankAmount',bank_amount,'fees',gross_amount-bank_amount,'settledDate',settled_date,'reference',reference,
    'notes',notes,'recordedBy',recorded_by,'voidedAt',voided_at,'voidReason',void_reason) order by created_at desc),'[]')
    into settlements from public.offline_bank_settlements where store_id=p_store and settled_date between p_start and p_end;
  return jsonb_build_object('receipts',receipts,'balances',balances,'settlements',settlements,
    'unknownDatedAmount',unknown_amount,'undatedAmount',undated);
end;
$$;

create function public.manage_offline_payment_finance(p_request jsonb,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  request_id uuid := (p_request->>'requestId')::uuid;
  request_data jsonb := jsonb_build_object('body',p_request,'actor',p_actor,'role',p_role);
  saved public.offline_finance_requests%rowtype;
  store text := p_request->>'storeId'; mode text := p_request->>'paymentMode';
  receipt record; gross numeric; bank numeric; available numeric; result jsonb;
  settlement public.offline_bank_settlements%rowtype;
begin
  if p_role is null or p_role not in ('owner','admin') then raise exception 'Administrator finance access required'; end if;
  if store is null or store not in ('fc','br') or request_id is null then raise exception 'Store and request ID required'; end if;
  perform pg_advisory_xact_lock(hashtextextended('offline-finance-request:'||request_id,0));
  select * into saved from public.offline_finance_requests f where f.request_id=(p_request->>'requestId')::uuid;
  if found then
    if saved.request is distinct from request_data then raise exception 'Request ID belongs to another finance action'; end if;
    return saved.result;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('offline-finance-store:'||store,0));
  if p_request->>'action'='classify' then
    if mode is null or mode not in ('Cash','UPI','Card','Bank Transfer') then raise exception 'Choose a verified payment mode'; end if;
    select * into receipt from public.offline_finance_receipts(store)
      where order_id=p_request->>'orderId' and receipt_index=(p_request->>'receiptIndex')::integer;
    if not found then raise exception 'Receipt not found in this store'; end if;
    if receipt.payment_mode<>'Unclassified' then raise exception 'Receipt already has a verified mode'; end if;
    if receipt.amount is distinct from (p_request->>'amount')::numeric
      or receipt.received_at is distinct from p_request->>'receivedAt' then raise exception 'Receipt changed; refresh finance'; end if;
    insert into public.offline_receipt_modes(order_id,receipt_index,amount,received_at,payment_mode,request_id,confirmed_by)
      values(receipt.order_id,receipt.receipt_index,receipt.amount,receipt.received_at,mode,request_id,p_actor);
    result := jsonb_build_object('classified',true);
  elsif p_request->>'action'='settle' then
    if mode is null or mode not in ('UPI','Card','Bank Transfer') then raise exception 'Choose a digital payment mode'; end if;
    gross := (p_request->>'grossAmount')::numeric; bank := (p_request->>'bankAmount')::numeric;
    if gross is null or bank is null or gross<=0 or bank<=0 or bank>gross or gross>=100000000
      or gross<>round(gross,2) or bank<>round(bank,2) then raise exception 'Enter valid gross and bank amounts with at most two decimals'; end if;
    if nullif(trim(p_request->>'reference'),'') is null or length(p_request->>'reference')>200
      or length(coalesce(p_request->>'notes',''))>500 then raise exception 'Bank reference required (up to 200 characters)'; end if;
    if public.offline_business_date(p_request->'settledDate')::date>(clock_timestamp() at time zone 'Asia/Kolkata')::date then
      raise exception 'Settlement date cannot be in the future';
    end if;
    select coalesce(sum(amount),0) into available from public.offline_finance_receipts(store)
      where payment_mode=mode and received_at is not null;
    select available-coalesce(sum(gross_amount),0) into available from public.offline_bank_settlements
      where store_id=store and payment_mode=mode and voided_at is null;
    if gross>available then raise exception 'Settlement exceeds the verified outstanding balance; refresh finance'; end if;
    insert into public.offline_bank_settlements(id,store_id,payment_mode,gross_amount,bank_amount,settled_date,reference,notes,recorded_by)
      values(request_id,store,mode,gross,bank,(p_request->>'settledDate')::date,trim(p_request->>'reference'),coalesce(p_request->>'notes',''),p_actor);
    result := jsonb_build_object('settlementId',request_id);
  elsif p_request->>'action'='void' then
    if nullif(trim(p_request->>'reason'),'') is null or length(p_request->>'reason')>500 then raise exception 'Reason required to void a settlement'; end if;
    select * into settlement from public.offline_bank_settlements where id=(p_request->>'settlementId')::uuid and store_id=store for update;
    if not found or settlement.voided_at is not null then raise exception 'Active settlement not found'; end if;
    update public.offline_bank_settlements set voided_at=clock_timestamp(),void_reason=trim(p_request->>'reason'),voided_by=p_actor where id=settlement.id;
    result := jsonb_build_object('voided',true);
  else raise exception 'Unknown finance action';
  end if;
  insert into public.offline_finance_requests values(request_id,request_data,result,clock_timestamp());
  return result;
end;
$$;
revoke all on function public.offline_payment_finance_report(text,date,date),public.manage_offline_payment_finance(jsonb,text,text),
  public.offline_finance_receipts(text) from public,anon,authenticated;
grant execute on function public.offline_payment_finance_report(text,date,date),public.manage_offline_payment_finance(jsonb,text,text),
  public.offline_finance_receipts(text) to service_role;
grant all on public.offline_receipt_modes,public.offline_bank_settlements,public.offline_finance_requests to service_role;
notify pgrst,'reload schema';
commit;
