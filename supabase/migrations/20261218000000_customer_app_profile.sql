begin;
set local lock_timeout = '5s';

-- Customer App sign-in profile, keyed by verified phone: the known name (so returning customers are not asked again)
-- and the delivery addresses they saved in the app (so they follow the customer across devices and browsers).
create or replace function public.customer_app_profile(p_phone text)
returns jsonb language sql stable security definer set search_path=public as $$
  select jsonb_build_object('name',coalesce(nullif(trim(data->>'name'),''),''),
    'addresses',case when jsonb_typeof(data->'appAddresses')='array' then data->'appAddresses' else '[]'::jsonb end)
  from public.offline_customers
  where public.offline_customer_phone(p_phone)<>''
    and public.offline_customer_phone(coalesce(data->>'phone',data->>'customerPhone'))=public.offline_customer_phone(p_phone)
  order by created_at,id limit 1;
$$;

-- p_addresses null leaves saved addresses untouched. A name only fills a blank or new profile; staff-entered names win.
create or replace function public.save_customer_app_profile(p_phone text,p_name text,p_addresses jsonb default null)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  phone text := public.offline_customer_phone(p_phone);
  name text := left(nullif(trim(p_name),''),120);
  addresses jsonb;
  customer_id text;
  customer_data jsonb;
begin
  if length(phone)<>10 then raise exception 'Invalid phone'; end if;
  if p_addresses is not null then
    if jsonb_typeof(p_addresses)<>'array' or jsonb_array_length(p_addresses)>10 then raise exception 'Invalid addresses'; end if;
    select coalesce(jsonb_agg(clean order by n),'[]'::jsonb) into addresses from (
      select n,jsonb_object_agg(key,left(trim(value),160)) clean
      from jsonb_array_elements(p_addresses) with ordinality a(item,n), jsonb_each_text(item)
      where jsonb_typeof(item)='object' and key in ('id','name','phone','pincode','house','area','city','state','kind')
      group by n) cleaned
    where clean ?& array['id','name','phone','pincode','house','area','city','state'];
  end if;
  perform pg_advisory_xact_lock(hashtextextended('offline-customer-phone:'||phone,0));
  select id,data into customer_id,customer_data from public.offline_customers
    where public.offline_customer_phone(coalesce(data->>'phone',data->>'customerPhone'))=phone
    order by created_at,id limit 1 for update;
  if customer_id is null then
    if name is null then return public.customer_app_profile(phone); end if;
    customer_id := gen_random_uuid()::text;
    customer_data := jsonb_build_object('name',name,'phone',phone,'createdFromStore','br','storeTags',jsonb_build_array('br'),
      'source','customer-app','createdAt',now(),'profileRevision',1,'customerRevision',1,'revision',1);
    insert into public.offline_customers(id,data) values(customer_id,customer_data);
  elsif name is not null and nullif(trim(customer_data->>'name'),'') is null then
    customer_data := customer_data || jsonb_build_object('name',name);
  end if;
  if addresses is not null then customer_data := customer_data || jsonb_build_object('appAddresses',addresses); end if;
  update public.offline_customers set data=customer_data || jsonb_build_object('updatedAt',now())
    where id=customer_id and data is distinct from customer_data;
  return public.customer_app_profile(phone);
end;
$$;

revoke all on function public.customer_app_profile(text) from public,anon,authenticated;
revoke all on function public.save_customer_app_profile(text,text,jsonb) from public,anon,authenticated;
grant execute on function public.customer_app_profile(text) to service_role;
grant execute on function public.save_customer_app_profile(text,text,jsonb) to service_role;

notify pgrst,'reload schema';
commit;
