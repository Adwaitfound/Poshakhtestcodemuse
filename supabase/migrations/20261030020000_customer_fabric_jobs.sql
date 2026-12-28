-- Customer-supplied fabric on stitching cards: optional photos and a short length/quantity note.
create or replace function public.unified_checkout_job(p_job jsonb,p_material jsonb)
returns jsonb language plpgsql set search_path=public as $$
declare field text; amount numeric; entry jsonb; fabric_qty text;
begin
  if jsonb_typeof(p_job) is distinct from 'object'
    or coalesce(p_job->>'id','') !~* '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
    or nullif(trim(p_job->>'type'),'') is null
    or p_job->>'measurementUnit' is null or p_job->>'measurementUnit' not in ('in','cm')
    or jsonb_typeof(p_job->'measurementsConfirmed') is distinct from 'boolean'
    or jsonb_typeof(p_job->'measurements') is distinct from 'object'
    or (p_job->'measurementsConfirmed'='true'::jsonb and p_job->'measurements'='{}'::jsonb)
    or exists(select 1 from jsonb_each(p_job->'measurements') where jsonb_typeof(value)<>'string')
    or (p_job->'measurementsConfirmed'='true'::jsonb and not exists(
      select 1 from jsonb_each_text(p_job->'measurements') where nullif(trim(value),'') is not null))
    or coalesce(p_job->>'dueDate','') !~ '^\d{4}-\d{2}-\d{2}$'
    or to_char((p_job->>'dueDate')::date,'YYYY-MM-DD')<>p_job->>'dueDate'
    or jsonb_typeof(p_job->'instructions') is distinct from 'string' then
    raise exception 'Job requires identity, type, due date and confirmed manual measurements';
  end if;
  foreach field in array array['serviceCharge','addonCharges','quantity'] loop
    if jsonb_typeof(p_job->field) is distinct from 'number' then raise exception 'Invalid job charge/quantity'; end if;
    amount := (p_job->>field)::numeric;
    if amount<0 or amount>10000000 or amount::text in ('NaN','Infinity','-Infinity')
      or (field='quantity' and (amount<1 or amount<>trunc(amount) or amount>10000))
      or (field<>'quantity' and amount<>round(amount,2)) then raise exception 'Invalid job charge/quantity'; end if;
  end loop;
  foreach field in array array['addons','designPhotos','measurementPhotos','customerFabricPhotos'] loop
    if field='customerFabricPhotos' and not (p_job ? field) then continue; end if;
    if jsonb_typeof(p_job->field) is distinct from 'array' or jsonb_array_length(p_job->field)>(case when field='addons' then 30 else 4 end) then raise exception 'Invalid job photos/addons'; end if;
    for entry in select value from jsonb_array_elements(p_job->field) loop
      if jsonb_typeof(entry)<>'string' or nullif(trim(entry#>>'{}'),'') is null
        or (field<>'addons' and length(entry#>>'{}')>2000000) then raise exception 'Invalid job photo/addon'; end if;
    end loop;
  end loop;
  if p_job ? 'customerFabricQty' and (jsonb_typeof(p_job->'customerFabricQty') is distinct from 'string'
    or length(p_job->>'customerFabricQty')>60) then raise exception 'Customer fabric length/quantity must be short text'; end if;
  if p_material is not null and (jsonb_array_length(coalesce(p_job->'customerFabricPhotos','[]'))>0
    or nullif(trim(coalesce(p_job->>'customerFabricQty','')),'') is not null) then
    raise exception 'Customer fabric details apply only when the customer brings the material';
  end if;
  fabric_qty := nullif(trim(coalesce(p_job->>'customerFabricQty','')),'');
  return p_job || jsonb_build_object('fabricId',null,'fabricMeters',0,'fabricRevenue',0,
    'materialLineId',p_material->>'id',
    'fabricName',coalesce(p_material->>'itemName','Customer fabric'||coalesce(' · '||fabric_qty,'')),
    'fabricPhotoUrl',coalesce(p_material->>'fabricPhotoUrl',case when p_material is null then p_job->'customerFabricPhotos'->>0 end),
    'fabricSource',case when p_material is null then 'Customer' else 'Stock' end,
    'status','Pending');
end;
$$;

-- Keep list photos lightweight, including customer fabric photos.
create or replace function public.offline_order_cache_list_data()
returns trigger language plpgsql set search_path=public as $$
begin
  new.list_data := coalesce(new.data,'{}') - array['trialImages','qcImages','paymentProofs'];
  if new.data->'unifiedCheckout'='true'::jsonb then
    new.list_data := new.list_data || jsonb_build_object('garments',
      (select coalesce(jsonb_agg(value-array['designPhotos','measurementPhotos','fabricPhotoUrl','customerFabricPhotos']),'[]')
        from jsonb_array_elements(new.data->'garments')),
      'items',(select coalesce(jsonb_agg(value-array['imageUrl','fabricPhotoUrl']),'[]')
        from jsonb_array_elements(new.data->'items')));
  end if;
  return new;
end;
$$;
