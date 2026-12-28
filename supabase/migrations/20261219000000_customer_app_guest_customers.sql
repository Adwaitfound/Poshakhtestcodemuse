begin;
set local lock_timeout = '5s';

-- One-line delivery address for staff screens and bills.
create or replace function public.customer_app_address_text(p_address jsonb)
returns text language sql immutable set search_path=public as $$
  select left(nullif(concat_ws(', ',nullif(trim(p_address->>'house'),''),nullif(trim(p_address->>'area'),''),nullif(trim(p_address->>'city'),''),
    nullif(trim(concat_ws(' - ',nullif(trim(p_address->>'state'),''),nullif(trim(p_address->>'pincode'),''))),'')),''),500);
$$;

create or replace function public.customer_app_clean_addresses(p_addresses jsonb)
returns jsonb language plpgsql immutable set search_path=public as $$
declare addresses jsonb;
begin
  if jsonb_typeof(p_addresses)<>'array' or jsonb_array_length(p_addresses)>10 then raise exception 'Invalid addresses'; end if;
  select coalesce(jsonb_agg(clean order by n),'[]'::jsonb) into addresses from (
    select n,jsonb_object_agg(key,left(trim(value),160)) clean
    from jsonb_array_elements(p_addresses) with ordinality a(item,n), jsonb_each_text(item)
    where jsonb_typeof(item)='object' and key in ('id','name','phone','pincode','house','area','city','state','kind')
    group by n) cleaned
  where clean ?& array['id','name','phone','pincode','house','area','city','state'];
  return addresses;
end;
$$;

-- Verified (signed-in) customers. p_addresses null leaves saved addresses untouched. A name only fills a blank or new
-- profile; staff-entered names, addresses and cities win. The first app address fills a blank staff address.
create or replace function public.save_customer_app_profile(p_phone text,p_name text,p_addresses jsonb default null)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  phone text := public.offline_customer_phone(p_phone);
  addresses jsonb := case when p_addresses is null then null else public.customer_app_clean_addresses(p_addresses) end;
  name text := left(coalesce(nullif(trim(p_name),''),nullif(trim(addresses->0->>'name'),'')),120);
  customer_id text;
  customer_data jsonb;
begin
  if length(phone)<>10 then raise exception 'Invalid phone'; end if;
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
  customer_data := customer_data || jsonb_build_object('phoneVerified',true);
  if addresses is not null then
    customer_data := customer_data || jsonb_build_object('appAddresses',addresses);
    if jsonb_array_length(addresses)>0 and nullif(trim(customer_data->>'address'),'') is null then
      customer_data := customer_data || jsonb_build_object('address',public.customer_app_address_text(addresses->0));
    end if;
    if jsonb_array_length(addresses)>0 and nullif(trim(customer_data->>'city'),'') is null then
      customer_data := customer_data || jsonb_build_object('city',addresses->0->>'city');
    end if;
  end if;
  update public.offline_customers set data=customer_data || jsonb_build_object('updatedAt',now())
    where id=customer_id and data is distinct from customer_data;
  return public.customer_app_profile(phone);
end;
$$;

-- Guests at checkout (phone not verified). Only ever creates a new customer for an unknown phone; never reads back or
-- changes an existing profile, so a guest cannot see or overwrite someone else's details.
create or replace function public.register_customer_app_guest(p_address jsonb)
returns text language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  address jsonb := public.customer_app_clean_addresses(jsonb_build_array(p_address))->0;
  phone text := public.offline_customer_phone(p_address->>'phone');
  name text := left(nullif(trim(p_address->>'name'),''),120);
begin
  if address is null or length(phone)<>10 or name is null then raise exception 'Invalid address'; end if;
  perform pg_advisory_xact_lock(hashtextextended('offline-customer-phone:'||phone,0));
  if exists(select 1 from public.offline_customers
    where public.offline_customer_phone(coalesce(data->>'phone',data->>'customerPhone'))=phone) then return 'existing'; end if;
  if (select count(*) from public.offline_customers where data->>'source'='customer-app-guest' and created_at>now()-interval '1 hour')>=40 then
    return 'busy';
  end if;
  insert into public.offline_customers(id,data) values(gen_random_uuid()::text,jsonb_build_object(
    'name',name,'phone',phone,'address',public.customer_app_address_text(address),'city',address->>'city',
    'appAddresses',jsonb_build_array(address),'phoneVerified',false,'createdFromStore','br','storeTags',jsonb_build_array('br'),
    'source','customer-app-guest','createdAt',now(),'profileRevision',1,'customerRevision',1,'revision',1));
  return 'created';
end;
$$;

revoke all on function public.customer_app_address_text(jsonb) from public,anon,authenticated;
revoke all on function public.customer_app_clean_addresses(jsonb) from public,anon,authenticated;
revoke all on function public.save_customer_app_profile(text,text,jsonb) from public,anon,authenticated;
revoke all on function public.register_customer_app_guest(jsonb) from public,anon,authenticated;
grant execute on function public.save_customer_app_profile(text,text,jsonb) to service_role;
grant execute on function public.register_customer_app_guest(jsonb) to service_role;

notify pgrst,'reload schema';
commit;
