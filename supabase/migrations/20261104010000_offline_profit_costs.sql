begin;
set local lock_timeout='5s';
create table public.offline_service_cost_rates (
  service text primary key,
  customer_charge numeric(14,2) check(customer_charge>=0),
  tailor_cost numeric(14,2) check(tailor_cost>=0),
  revision integer not null default 1,
  updated_by text not null,
  updated_at timestamptz not null default clock_timestamp()
);
create table public.offline_job_costs (
  order_id text not null references public.offline_orders(id),
  job_id text not null,
  unit_cost numeric(14,2) not null check(unit_cost>=0),
  revision integer not null default 1,
  updated_by text not null,
  updated_at timestamptz not null default clock_timestamp(),
  primary key(order_id,job_id)
);
create table public.offline_profit_cost_audit (
  request_id uuid primary key,
  request jsonb not null,
  result jsonb not null,
  created_at timestamptz not null default clock_timestamp()
);
alter table public.offline_service_cost_rates enable row level security;
alter table public.offline_job_costs enable row level security;
alter table public.offline_profit_cost_audit enable row level security;
revoke all on public.offline_service_cost_rates,public.offline_job_costs,public.offline_profit_cost_audit from anon,authenticated;
grant all on public.offline_service_cost_rates,public.offline_job_costs,public.offline_profit_cost_audit to service_role;

create function public.manage_offline_profit_cost(p_request jsonb,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  rid uuid := (p_request->>'requestId')::uuid;
  payload jsonb := jsonb_build_object('body',p_request,'actor',p_actor,'role',p_role);
  saved public.offline_profit_cost_audit%rowtype;
  prior public.offline_service_cost_rates%rowtype;
  job_prior public.offline_job_costs%rowtype;
  v_service text := trim(p_request->>'service');
  cost numeric; charge numeric; result jsonb; config jsonb; bill jsonb; exists_job boolean;
begin
  if p_role is null or p_role not in ('admin','owner') then raise exception 'Administrator cost access required'; end if;
  if rid is null then raise exception 'Request ID required'; end if;
  perform pg_advisory_xact_lock(hashtextextended('offline-profit-cost:'||rid,0));
  select * into saved from public.offline_profit_cost_audit where request_id=rid;
  if found then
    if saved.request is distinct from payload then raise exception 'Request ID belongs to another cost action'; end if;
    return saved.result;
  end if;
  cost := (p_request->>'tailorCost')::numeric;
  if cost is not null and (cost<0 or cost>=100000000 or cost<>round(cost,2)) then raise exception 'Valid tailor cost with two decimals required'; end if;
  if p_request->>'action'='rate' then
    if v_service is null or v_service='' or length(v_service)>120 then raise exception 'Service required'; end if;
    charge := (p_request->>'customerCharge')::numeric;
    if charge is null or charge<0 or charge>=100000000 or charge<>round(charge,2) then raise exception 'Valid customer charge required'; end if;
    perform pg_advisory_xact_lock(hashtextextended('offline-service-cost:'||v_service,0));
    select * into prior from public.offline_service_cost_rates where service=v_service;
    if coalesce(prior.revision,0) is distinct from (p_request->>'expectedRevision')::integer then raise exception 'Service cost changed; refresh first'; end if;
    perform pg_advisory_xact_lock(hashtextextended('offline-profit-price-config',0));
    select data into config from public.offline_prices where id='config' for update;
    if config is null or config='{}' then
      select coalesce(jsonb_object_agg(key,jsonb_build_object('basePrice',value,'addons','{}'::jsonb)),'{}') into config
        from public.offline_prices p cross join lateral jsonb_each(to_jsonb(p)-array['id','data','created_at','updated_at'])
        where p.id='config' and jsonb_typeof(value)='number';
    end if;
    config := coalesce(config,'{}') || jsonb_build_object(v_service,
      (case when jsonb_typeof(config->v_service)='object' then config->v_service else '{"addons":{}}'::jsonb end)
        || jsonb_build_object('basePrice',charge));
    insert into public.offline_prices(id,data,updated_at) values('config',config,clock_timestamp())
      on conflict(id) do update set data=excluded.data,updated_at=excluded.updated_at;
    insert into public.offline_service_cost_rates(service,customer_charge,tailor_cost,updated_by)
      values(v_service,charge,cost,p_actor)
      on conflict on constraint offline_service_cost_rates_pkey do update set customer_charge=charge,tailor_cost=cost,
        revision=offline_service_cost_rates.revision+1,updated_by=p_actor,updated_at=clock_timestamp();
    result := jsonb_build_object('saved',true,'before',to_jsonb(prior),
      'after',jsonb_build_object('customerCharge',charge,'tailorCost',cost,'revision',coalesce(prior.revision,0)+1));
  elsif p_request->>'action'='job' then
    if cost is null then raise exception 'Enter the cost per garment'; end if;
    select data into bill from public.offline_orders where id=p_request->>'orderId';
    if bill is null or coalesce(bill->>'storeId','fc') is distinct from p_request->>'storeId' then raise exception 'Order not found in this store'; end if;
    select exists(select 1 from jsonb_array_elements(coalesce(bill->'garments','[]')) with ordinality j
      where coalesce(j.value->>'id',substr(md5((p_request->>'orderId')||':legacy-job:'||j.ordinality),1,8)||'-'||
        substr(md5((p_request->>'orderId')||':legacy-job:'||j.ordinality),9,4)||'-'||
        substr(md5((p_request->>'orderId')||':legacy-job:'||j.ordinality),13,4)||'-'||
        substr(md5((p_request->>'orderId')||':legacy-job:'||j.ordinality),17,4)||'-'||
        substr(md5((p_request->>'orderId')||':legacy-job:'||j.ordinality),21,12))=p_request->>'jobId') into exists_job;
    if not exists_job and nullif(bill->>'garmentType','') is not null then
      exists_job := replace(p_request->>'jobId','-','')=md5((p_request->>'orderId')||':legacy-job:1');
    end if;
    if not exists_job then raise exception 'Garment job not found'; end if;
    perform pg_advisory_xact_lock(hashtextextended('offline-job-cost:'||(p_request->>'orderId')||':'||(p_request->>'jobId'),0));
    select * into job_prior from public.offline_job_costs where order_id=p_request->>'orderId' and job_id=p_request->>'jobId';
    if coalesce(job_prior.revision,0) is distinct from (p_request->>'expectedRevision')::integer then raise exception 'Job cost changed; refresh first'; end if;
    insert into public.offline_job_costs(order_id,job_id,unit_cost,updated_by) values(p_request->>'orderId',p_request->>'jobId',cost,p_actor)
      on conflict(order_id,job_id) do update set unit_cost=cost,revision=offline_job_costs.revision+1,updated_by=p_actor,updated_at=clock_timestamp();
    result := jsonb_build_object('saved',true,'before',to_jsonb(job_prior),
      'after',jsonb_build_object('unitCost',cost,'revision',coalesce(job_prior.revision,0)+1));
  else raise exception 'Unknown cost action';
  end if;
  insert into public.offline_profit_cost_audit values(rid,payload,result,clock_timestamp());
  return result;
end;
$$;
revoke all on function public.manage_offline_profit_cost(jsonb,text,text) from public,anon,authenticated;
grant execute on function public.manage_offline_profit_cost(jsonb,text,text) to service_role;
notify pgrst,'reload schema';
commit;
