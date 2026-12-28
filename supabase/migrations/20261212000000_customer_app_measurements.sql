begin;
set local lock_timeout = '5s';

-- Measurements customers type in the Customer App are self-measured: they are kept beside (never over) staff-confirmed
-- profiles, per garment, so staff can review them and confirm a profile in the customer's Measurements tab.
create or replace function public.save_customer_app_measurements(p_phone text,p_name text,p_garment text,p_unit text,p_values jsonb,p_ref text default null)
returns text language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  phone text := public.offline_customer_phone(p_phone);
  garment text := left(nullif(trim(p_garment),''),60);
  fields jsonb;
  customer_id text;
  customer_data jsonb;
begin
  if phone='' or garment is null or p_unit not in ('in','cm') or jsonb_typeof(p_values) is distinct from 'object' then raise exception 'Invalid measurements'; end if;
  select jsonb_object_agg(left(key,40),trim(value)) into fields from (
    select key,value from jsonb_each_text(p_values) where trim(value) ~ '^\d{1,3}(\.\d{1,2})?$' and trim(value)::numeric>0 order by key limit 40) entries;
  if fields is null then return null; end if;
  perform pg_advisory_xact_lock(hashtextextended('offline-customer-phone:'||phone,0));
  select id,data into customer_id,customer_data from public.offline_customers
    where public.offline_customer_phone(coalesce(data->>'phone',data->>'customerPhone'))=phone
    order by created_at,id limit 1 for update;
  if customer_id is null then
    if nullif(trim(p_name),'') is null then raise exception 'Customer name required'; end if;
    customer_id := gen_random_uuid()::text;
    customer_data := jsonb_build_object('name',left(trim(p_name),120),'phone',phone,'createdFromStore','br','storeTags',jsonb_build_array('br'),
      'source','customer-app','createdAt',now(),'profileRevision',1,'customerRevision',1,'revision',1);
    insert into public.offline_customers(id,data) values(customer_id,customer_data);
  end if;
  customer_data := customer_data || jsonb_build_object('appMeasurementsByGarment',
    coalesce(customer_data->'appMeasurementsByGarment','{}'::jsonb) || jsonb_build_object(garment,jsonb_build_object(
      'garmentType',garment,'measurements',fields,'measurementUnit',p_unit,'savedAt',now(),'source','customer-app','appOrderRef',p_ref)),
    'updatedAt',now());
  update public.offline_customers set data=customer_data where id=customer_id;
  return customer_id;
end;
$$;
revoke all on function public.save_customer_app_measurements(text,text,text,text,jsonb,text) from public,anon,authenticated;
grant execute on function public.save_customer_app_measurements(text,text,text,text,jsonb,text) to service_role;

-- Bring in measurements already sent with app orders and design requests.
do $$
declare saved record;
begin
  for saved in select i.ref, i.intake->'customer' as customer, job from public.customer_app_intakes i,
      jsonb_array_elements(i.intake->'bills') bill, jsonb_array_elements(coalesce(bill->'garments','[]'::jsonb)) job
    where jsonb_typeof(job->'measurements')='object' and job->'measurements'<>'{}'::jsonb order by i.created_at
  loop
    perform public.save_customer_app_measurements(saved.customer->>'phone',saved.customer->>'name',saved.job->>'type',
      coalesce(saved.job->>'measurementUnit','in'),saved.job->'measurements',saved.ref);
  end loop;
end;
$$;

notify pgrst,'reload schema';
commit;
