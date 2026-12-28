-- Fixed tailor list for offline tailoring jobs, per-tailor stitching rates,
-- and a cost snapshot on each job when it is assigned.
create table if not exists public.offline_tailors (
  name text primary key check (length(name) between 1 and 120 and name = btrim(name)),
  active boolean not null default true,
  created_by text,
  created_at timestamptz not null default now()
);

create table if not exists public.offline_tailor_rates (
  tailor_name text not null references public.offline_tailors(name) on update cascade,
  service text not null check (length(service) between 1 and 120 and service = btrim(service)),
  cost numeric not null check (cost >= 0 and cost < 100000000),
  updated_by text,
  updated_at timestamptz not null default now(),
  primary key (tailor_name, service)
);

alter table public.offline_tailors enable row level security;
alter table public.offline_tailor_rates enable row level security;
revoke all on public.offline_tailors, public.offline_tailor_rates from anon, authenticated;
grant all on public.offline_tailors, public.offline_tailor_rates to service_role;

insert into public.offline_tailors (name, created_by) values ('Azim', 'setup'), ('Allaudin', 'setup')
on conflict (name) do nothing;

do $$
begin
  if not exists (select 1 from pg_proc where proname = 'manage_offline_tailoring_job_before_tailor_rates') then
    alter function public.manage_offline_tailoring_job(jsonb, text, text) rename to manage_offline_tailoring_job_before_tailor_rates;
  end if;
end $$;
revoke all on function public.manage_offline_tailoring_job_before_tailor_rates(jsonb, text, text) from public, anon, authenticated;

create or replace function public.manage_offline_tailoring_job(p_request jsonb, p_actor text, p_role text)
returns jsonb language plpgsql security definer set search_path = public as $function$
#variable_conflict use_variable
declare
  result jsonb;
  order_id text := p_request->>'orderId';
  job_id text := p_request->>'jobId';
  request_id uuid := (p_request->>'requestId')::uuid;
  tailor text := nullif(btrim(p_request->>'tailorName'), '');
  job_type text;
  rate numeric;
begin
  if p_request->>'action' = 'assign' and not exists (
    select 1 from public.offline_tailors t where t.name = tailor and t.active
  ) then
    raise exception 'Choose a tailor from the tailor list';
  end if;
  result := public.manage_offline_tailoring_job_before_tailor_rates(p_request, p_actor, p_role);
  if p_request->>'action' <> 'assign' then return result; end if;

  select g->>'type' into job_type from jsonb_array_elements(result->'garments') g where g->>'id' = job_id;
  select r.cost into rate from public.offline_tailor_rates r
    where r.tailor_name = tailor and lower(r.service) = lower(job_type);
  result := jsonb_set(result, '{garments}', (
    select jsonb_agg(case when value->>'id' = job_id and value->>'tailorName' = tailor
      then value || jsonb_build_object('tailorCost', rate) else value end order by ordinal)
    from jsonb_array_elements(result->'garments') with ordinality entries(value, ordinal)));
  perform set_config('poshakh.tailoring_stage_write', order_id, true);
  perform set_config('poshakh.unified_order', order_id, true);
  update public.offline_orders set data = result where id = order_id;
  update public.offline_tailoring_actions set after_data = result where offline_tailoring_actions.request_id = request_id;
  perform set_config('poshakh.tailoring_stage_write', '', true);
  perform set_config('poshakh.unified_order', '', true);
  return result;
end;
$function$;
revoke all on function public.manage_offline_tailoring_job(jsonb, text, text) from public, anon, authenticated;
grant execute on function public.manage_offline_tailoring_job(jsonb, text, text) to service_role;

-- Some older bills store "items": null, which made every update to them fail in this trigger.
create or replace function public.offline_order_cache_list_data()
returns trigger language plpgsql set search_path to 'public' as $function$
declare job_entry record; stage_entry record; summary jsonb; job_summary jsonb;
  line_items jsonb := case when jsonb_typeof(new.data->'items')='array' then new.data->'items' else '[]'::jsonb end;
begin
  new.list_data := coalesce(new.data,'{}') - array['trialImages','qcImages','paymentProofs','qualityChecks'];
  if jsonb_typeof(new.data->'garments')='array' then
    new.list_data := new.list_data || jsonb_build_object('garments',
      (select coalesce(jsonb_agg(
        (value-array['designPhotos','measurementPhotos','fabricPhotoUrl','customerFabricPhotos','measurementBook','sourceImageUrl']) ||
        case when jsonb_typeof(value->'materials')='array' then jsonb_build_object('materials',
          (select coalesce(jsonb_agg(material-'sourceImageUrl'),'[]'::jsonb)
            from jsonb_array_elements(value->'materials') material))
          else '{}'::jsonb end ||
        case when jsonb_typeof(value->'tailoringHistory')='array' then jsonb_build_object('tailoringHistory',
          (select coalesce(jsonb_agg(history_event-'photos'),'[]'::jsonb)
            from jsonb_array_elements(value->'tailoringHistory') history_event))
          else '{}'::jsonb end),'[]'::jsonb)
        from jsonb_array_elements(new.data->'garments')),
      'items',(select coalesce(jsonb_agg(value-array['imageUrl','fabricPhotoUrl']),'[]')
        from jsonb_array_elements(line_items)));
  end if;
  if new.data->'unifiedCheckout'='true'::jsonb then
    new.list_data := new.list_data || jsonb_build_object('items',
      (select coalesce(jsonb_agg(value-array['imageUrl','fabricPhotoUrl']),'[]')
        from jsonb_array_elements(line_items)));
    summary := '{}';
    for job_entry in select * from jsonb_each(coalesce(new.data->'qualityChecks','{}')) loop
      job_summary := '{}';
      for stage_entry in select * from jsonb_each(job_entry.value) loop
        job_summary := job_summary || jsonb_build_object(stage_entry.key,
          case when jsonb_typeof(stage_entry.value)='object' then stage_entry.value-'photos' else stage_entry.value end);
      end loop;
      summary := summary || jsonb_build_object(job_entry.key,job_summary);
    end loop;
    new.list_data := new.list_data || jsonb_build_object('qualityChecks',summary);
  end if;
  return new;
end;
$function$;

-- Merge hand-typed spellings into the fixed tailor names (job and legacy order level).
-- Cancelled bills are read-only and stay as they were.
do $$
declare
  entry record;
  aliases jsonb := '{"Azim Bhai":"Azim","Azi":"Azim","Az":"Azim","Axim":"Azim","Azim master":"Azim","Allauddin":"Allaudin","Alladin":"Allaudin"}';
  next_data jsonb;
begin
  for entry in
    select id, data from public.offline_orders
    where coalesce(data->>'status', '') <> 'Cancelled' and (aliases ? coalesce(data->>'tailorName', '')
       or (jsonb_typeof(data->'garments') = 'array' and exists (
         select 1 from jsonb_array_elements(data->'garments') g where aliases ? coalesce(g->>'tailorName', ''))))
  loop
    next_data := entry.data;
    if aliases ? coalesce(next_data->>'tailorName', '') then
      next_data := next_data || jsonb_build_object('tailorName', aliases->>(next_data->>'tailorName'));
    end if;
    if jsonb_typeof(next_data->'garments') = 'array' then
      next_data := jsonb_set(next_data, '{garments}', (
        select jsonb_agg(case when aliases ? coalesce(value->>'tailorName', '')
          then value || jsonb_build_object('tailorName', aliases->>(value->>'tailorName')) else value end order by ordinal)
        from jsonb_array_elements(next_data->'garments') with ordinality entries(value, ordinal)));
    end if;
    perform set_config('poshakh.tailoring_stage_write', entry.id, true);
    perform set_config('poshakh.unified_order', entry.id, true);
    update public.offline_orders set data = next_data where id = entry.id;
  end loop;
  perform set_config('poshakh.tailoring_stage_write', '', true);
  perform set_config('poshakh.unified_order', '', true);
end $$;
