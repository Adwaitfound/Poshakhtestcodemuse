-- Keep reusable customer measurements in the same transaction as the order.
begin;

create function public.sync_confirmed_customer_measurements(p_order jsonb, p_previous jsonb)
returns void language plpgsql security definer set search_path=public as $$
declare
  job jsonb; old_job jsonb; profile jsonb; customer_data jsonb; customer_id text;
  fields jsonb; garment text; recorded_at timestamptz;
begin
  if p_order->>'unifiedCheckout' is distinct from 'true' or p_order->>'status'='Cancelled' then return; end if;
  customer_id := p_order->>'customerId';
  select data into customer_data from public.offline_customers where id=customer_id for update;
  if not found then raise exception 'Customer not found while saving confirmed measurements'; end if;
  recorded_at := coalesce((p_order->>'updatedAt')::timestamptz,now());
  for job in select value from jsonb_array_elements(coalesce(p_order->'garments','[]')) loop
    if job->'measurementsConfirmed' is distinct from 'true'::jsonb
      or job->>'measurementUnit' not in ('in','cm') then continue; end if;
    select value into old_job from jsonb_array_elements(coalesce(p_previous->'garments','[]'))
      where value->>'id'=job->>'id' limit 1;
    if old_job->'measurementsConfirmed'='true'::jsonb
      and old_job->'measurements' is not distinct from job->'measurements'
      and old_job->'measurementUnit' is not distinct from job->'measurementUnit'
      and old_job->'type' is not distinct from job->'type' then continue; end if;
    select jsonb_object_agg(key,value) into fields from jsonb_each_text(job->'measurements')
      where nullif(trim(value),'') is not null;
    garment := nullif(trim(job->>'type'),'');
    if fields is null or garment is null then continue; end if;
    profile := jsonb_build_object('measurements',fields,'measurementUnit',job->>'measurementUnit',
      'garmentType',garment,'orderId',p_order->>'id','jobId',job->>'id','confirmedAt',recorded_at);
    customer_data := customer_data || jsonb_build_object(
      'measurementProfilesByGarment',coalesce(customer_data->'measurementProfilesByGarment','{}') || jsonb_build_object(garment,profile),
      'latestMeasurementProfile',profile,
      'measurementsByGarment',coalesce(customer_data->'measurementsByGarment','{}') || jsonb_build_object(garment,fields),
      'measurements',fields,'measurementUnit',job->>'measurementUnit','updatedAt',now());
  end loop;
  update public.offline_customers set data=customer_data where id=customer_id and data is distinct from customer_data;
end;
$$;

create function public.sync_order_customer_measurements()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  perform public.sync_confirmed_customer_measurements(new.data || jsonb_build_object('id',new.id,'updatedAt',clock_timestamp()),case when tg_op='UPDATE' then old.data else null end);
  return new;
end;
$$;

create trigger offline_order_confirmed_customer_measurements
after insert or update of data on public.offline_orders
for each row execute function public.sync_order_customer_measurements();

revoke all on function public.sync_confirmed_customer_measurements(jsonb,jsonb) from public,anon,authenticated;
revoke all on function public.sync_order_customer_measurements() from public,anon,authenticated;

-- Import existing confirmed unified jobs oldest first; drafts never become defaults.
do $$
declare saved record;
begin
  for saved in select data || jsonb_build_object('id',id) as data from public.offline_orders
    where data->>'unifiedCheckout'='true' and data->>'status'<>'Cancelled'
      and exists(select 1 from public.offline_customers c where c.id=offline_orders.data->>'customerId')
    order by coalesce((data->>'updatedAt')::timestamptz,created_at),id
  loop
    perform public.sync_confirmed_customer_measurements(saved.data,null);
  end loop;
end;
$$;

commit;
