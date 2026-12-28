begin;

-- Standalone Tailor Floor documents deliberately do not share the retired floor,
-- production-costing, stock, reservations, or inventory transaction paths.
create table if not exists public.tailor_replica_documents (
  collection text not null check (collection in ('ledger','priority_tasks','config')),
  id text not null check (id ~ '^[A-Za-z0-9_-]{1,128}$'),
  data jsonb not null check (jsonb_typeof(data) = 'object'),
  updated_at timestamptz not null default now(),
  updated_by text not null,
  primary key (collection,id),
  check (collection <> 'config' or id = 'setup')
);
create table if not exists public.tailor_replica_state (
  singleton boolean primary key default true check (singleton),
  revision bigint not null default 0 check (revision between 0 and 9007199254740991)
);
insert into public.tailor_replica_state(singleton) values(true) on conflict do nothing;
create table if not exists public.tailor_replica_requests (
  request_id uuid primary key,
  fingerprint text not null,
  revision bigint not null,
  actor text not null,
  created_at timestamptz not null default now()
);
alter table public.tailor_replica_documents enable row level security;
alter table public.tailor_replica_state enable row level security;
alter table public.tailor_replica_requests enable row level security;
revoke all on public.tailor_replica_documents, public.tailor_replica_state, public.tailor_replica_requests from public, anon, authenticated;

create or replace function public.tailor_replica_validate_document(p_collection text,p_data jsonb)
returns void language plpgsql set search_path = public, pg_temp as $$
declare
  v_allowed text[];
  v_required text[];
  v_key text;
  v_value jsonb;
  v_item jsonb;
  v_text text;
  v_count numeric := 0;
  v_date date;
begin
  if jsonb_typeof(p_data) is distinct from 'object' then
    raise exception 'TAILOR_REPLICA_INVALID: Document data must be an object';
  end if;
  if octet_length(p_data::text) > 12582912 then
    raise exception 'TAILOR_REPLICA_INVALID: Document exceeds 12 MB';
  end if;
  if p_collection = 'config' then
    v_allowed := array['tailors','products','updatedAt'];
    v_required := array['tailors','products'];
  elsif p_collection = 'ledger' then
    v_allowed := array['type','date','tailor','product','sizes','pieceRate','platform','orderNumber','workType','totalPieces','amount','imageUrls','qcStatus','timestamp','note','periodStart','periodEnd','signature'];
    v_required := array['type','date','tailor','amount'];
    if p_data->>'type' = 'production' then
      v_required := v_required || array['product','sizes','pieceRate','totalPieces','workType','qcStatus'];
    end if;
  elsif p_collection = 'priority_tasks' then
    v_allowed := array['product','size','quantity','pieceRate','platform','assignee','priority','orderNumber','status','workType','createdAt','startedBy','startedAt'];
    v_required := array['product','size','quantity','pieceRate','status'];
  else
    raise exception 'TAILOR_REPLICA_INVALID: Unknown document collection';
  end if;
  if not p_data ?& v_required then raise exception 'TAILOR_REPLICA_INVALID: Missing required document fields'; end if;
  for v_key,v_value in select * from jsonb_each(p_data) loop
    if not v_key = any(v_allowed) then raise exception 'TAILOR_REPLICA_INVALID: Unsupported document field'; end if;
    if v_key in ('quantity','totalPieces','pieceRate','amount') then
      if jsonb_typeof(v_value) <> 'number' or (v_value::text)::numeric < 0 or (v_value::text)::numeric > 1000000000 then
        raise exception 'TAILOR_REPLICA_INVALID: Quantities and amounts must be finite nonnegative numbers';
      end if;
      if v_key in ('quantity','totalPieces') and ((v_value::text)::numeric <> trunc((v_value::text)::numeric) or (v_value::text)::numeric > 1000000) then
        raise exception 'TAILOR_REPLICA_INVALID: Piece quantities must be whole numbers below one million';
      end if;
    elsif v_key = 'sizes' then
      if jsonb_typeof(v_value) <> 'object' or (select count(*) from jsonb_object_keys(v_value)) > 100 then raise exception 'TAILOR_REPLICA_INVALID: Invalid sizes'; end if;
      for v_text,v_item in select * from jsonb_each(v_value) loop
        if length(btrim(v_text)) = 0 or length(v_text) > 40 or jsonb_typeof(v_item) <> 'number' then raise exception 'TAILOR_REPLICA_INVALID: Invalid size quantity'; end if;
        if (v_item::text)::numeric < 0 or (v_item::text)::numeric > 1000000 or (v_item::text)::numeric <> trunc((v_item::text)::numeric) then raise exception 'TAILOR_REPLICA_INVALID: Invalid size quantity'; end if;
        v_count := v_count + (v_item::text)::numeric;
      end loop;
    elsif v_key in ('imageUrls','signature') then
      if v_key = 'imageUrls' then
        if jsonb_typeof(v_value) <> 'object' or exists(select 1 from jsonb_object_keys(v_value) k where k not in ('chest','waist','hip')) then raise exception 'TAILOR_REPLICA_INVALID: Invalid QC photos'; end if;
      end if;
      for v_item in select value from jsonb_each(case when v_key = 'imageUrls' then v_value else jsonb_build_object('signature',v_value) end) loop
        if v_item = 'null'::jsonb or v_item = '""'::jsonb then continue; end if;
        v_text := v_item #>> '{}';
        if jsonb_typeof(v_item) <> 'string' or length(v_text) > 2097152 then raise exception 'TAILOR_REPLICA_INVALID: QC photo exceeds 2 MB'; end if;
        if v_text ~ '^data:image/(jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$' then
          if length(split_part(v_text,',',2)) % 4 <> 0 or
            (v_text like 'data:image/png%' and substring(encode(decode(split_part(v_text,',',2),'base64'),'hex') from 1 for 16) <> '89504e470d0a1a0a') or
            (v_text like 'data:image/jpeg%' and substring(encode(decode(split_part(v_text,',',2),'base64'),'hex') from 1 for 6) <> 'ffd8ff') then
            raise exception 'TAILOR_REPLICA_INVALID: Invalid image content';
          end if;
        elsif length(v_text) > 4096 or v_text !~ '^https://[^/@[:space:]]+([/?#][^[:space:]]*)?$' then
          raise exception 'TAILOR_REPLICA_INVALID: Images must be HTTPS URLs or PNG/JPEG data';
        end if;
      end loop;
    elsif v_key = 'tailors' then
      if jsonb_typeof(v_value) <> 'array' or jsonb_array_length(v_value) > 500 then raise exception 'TAILOR_REPLICA_INVALID: Invalid tailors'; end if;
      for v_item in select value from jsonb_array_elements(v_value) loop
        if jsonb_typeof(v_item) <> 'string' or length(btrim(v_item #>> '{}')) = 0 or length(v_item #>> '{}') > 200 then raise exception 'TAILOR_REPLICA_INVALID: Invalid tailor name'; end if;
      end loop;
      if (select count(*) <> count(distinct value) from jsonb_array_elements(v_value)) then raise exception 'TAILOR_REPLICA_INVALID: Duplicate tailor names'; end if;
    elsif v_key = 'products' then
      if jsonb_typeof(v_value) <> 'array' or jsonb_array_length(v_value) > 2000 then raise exception 'TAILOR_REPLICA_INVALID: Invalid products'; end if;
      for v_item in select value from jsonb_array_elements(v_value) loop
        if jsonb_typeof(v_item) <> 'object' or not v_item ?& array['name','image'] or
          exists(select 1 from jsonb_object_keys(v_item) k where k not in ('name','image')) or
          jsonb_typeof(v_item->'name') <> 'string' or length(btrim(v_item->>'name')) = 0 or length(v_item->>'name') > 300 or
          jsonb_typeof(v_item->'image') <> 'string' or length(v_item->>'image') > 4096 then
          raise exception 'TAILOR_REPLICA_INVALID: Invalid product';
        end if;
        if v_item->>'image' <> '' and v_item->>'image' !~ '^https://[^/@[:space:]]+([/?#][^[:space:]]*)?$' then raise exception 'TAILOR_REPLICA_INVALID: Product images must use HTTPS'; end if;
      end loop;
      if (select count(*) <> count(distinct value->>'name') from jsonb_array_elements(v_value)) then raise exception 'TAILOR_REPLICA_INVALID: Duplicate product names'; end if;
    elsif v_key = 'type' then
      if v_value not in ('"production"'::jsonb,'"payment"'::jsonb) then raise exception 'TAILOR_REPLICA_INVALID: Invalid ledger type'; end if;
    elsif v_key = 'qcStatus' then
      if v_value not in ('"pending"'::jsonb,'"approved"'::jsonb,'"rejected"'::jsonb) then raise exception 'TAILOR_REPLICA_INVALID: Invalid QC status'; end if;
    elsif v_key = 'status' then
      if v_value not in ('"pending"'::jsonb,'"in_progress"'::jsonb,'"completed"'::jsonb,'"cancelled"'::jsonb,'"rejected"'::jsonb) then raise exception 'TAILOR_REPLICA_INVALID: Invalid task status'; end if;
    elsif v_key = 'workType' then
      if v_value not in ('"Cut"'::jsonb,'"Stitch"'::jsonb,'"Both"'::jsonb) then raise exception 'TAILOR_REPLICA_INVALID: Invalid work type'; end if;
    elsif v_key = 'priority' then
      if jsonb_typeof(v_value) not in ('string','number') or (v_value #>> '{}') not in ('1','2','3','4','Urgent','High','Normal','Low') then raise exception 'TAILOR_REPLICA_INVALID: Invalid priority'; end if;
    elsif v_key in ('startedBy','startedAt') and v_value = 'null'::jsonb then
      continue;
    else
      if jsonb_typeof(v_value) <> 'string' or length(v_value #>> '{}') > (case when v_key = 'note' then 4000 else 500 end) then raise exception 'TAILOR_REPLICA_INVALID: Invalid text field'; end if;
      if v_key in ('tailor','product','size','date') and length(btrim(v_value #>> '{}')) = 0 then raise exception 'TAILOR_REPLICA_INVALID: Required text is empty'; end if;
      if v_key in ('date','periodStart','periodEnd') and v_value <> '""'::jsonb then
        v_text := v_value #>> '{}';
        if v_text !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then raise exception 'TAILOR_REPLICA_INVALID: Invalid date'; end if;
        begin
          v_date := v_text::date;
        exception when others then raise exception 'TAILOR_REPLICA_INVALID: Invalid date';
        end;
      end if;
    end if;
  end loop;
  if p_collection = 'ledger' and p_data->>'type' = 'production' then
    if v_count <= 0 or v_count <> (p_data->>'totalPieces')::numeric or
      abs((p_data->>'amount')::numeric - v_count*(p_data->>'pieceRate')::numeric) > 0.000001 then
      raise exception 'TAILOR_REPLICA_INVALID: Production pieces, sizes, rate and amount must agree';
    end if;
  end if;
  if p_collection = 'priority_tasks' and (p_data->>'quantity')::numeric = 0 and p_data->>'status' <> 'cancelled' then
    raise exception 'TAILOR_REPLICA_INVALID: Only cancelled tasks may have zero quantity';
  end if;
end;
$$;

create or replace function public.tailor_replica_snapshot()
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object(
    'revision', (select revision from public.tailor_replica_state where singleton),
    'ledger', coalesce((select jsonb_agg(data || jsonb_build_object('id',id) order by data->>'date' desc,id) from public.tailor_replica_documents where collection = 'ledger'),'[]'::jsonb),
    'tasks', coalesce((select jsonb_agg(data || jsonb_build_object('id',id) order by data->>'createdAt',id) from public.tailor_replica_documents where collection = 'priority_tasks'),'[]'::jsonb),
    'setup', coalesce((select jsonb_build_object('tailors',data->'tailors','products',data->'products') from public.tailor_replica_documents where collection='config' and id='setup'),'{"tailors":[],"products":[]}'::jsonb)
  );
$$;

create or replace function public.tailor_replica_commit(p_request jsonb,p_actor text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_revision bigint;
  v_id uuid;
  v_fingerprint text;
  v_saved text;
  v_operation jsonb;
  v_collection text;
  v_document_id text;
  v_kind text;
  v_previous jsonb;
  v_next jsonb;
  v_before_tasks jsonb;
  v_cut_sizes jsonb := '[]'::jsonb;
  v_new_tasks jsonb := '[]'::jsonb;
  v_size record;
  v_seen text[] := array[]::text[];
begin
  if p_actor is null or length(btrim(p_actor)) = 0 or length(p_actor) > 500 then raise exception 'TAILOR_REPLICA_INVALID: Invalid actor'; end if;
  if jsonb_typeof(p_request) is distinct from 'object' or p_request->>'action' is distinct from 'commit' or
    octet_length(p_request::text) > 12582912 or
    exists(select 1 from jsonb_object_keys(p_request) k where k not in ('action','requestId','expectedRevision','operations')) then
    raise exception 'TAILOR_REPLICA_INVALID: Invalid commit request';
  end if;
  if coalesce(p_request->>'requestId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then raise exception 'TAILOR_REPLICA_INVALID: requestId must be a UUID'; end if;
  v_id := (p_request->>'requestId')::uuid;
  if jsonb_typeof(p_request->'expectedRevision') is distinct from 'number' or
    coalesce(p_request->>'expectedRevision','') !~ '^[0-9]+$' or
    (p_request->>'expectedRevision')::numeric > 9007199254740991 then
    raise exception 'TAILOR_REPLICA_INVALID: Invalid expectedRevision';
  end if;
  if jsonb_typeof(p_request->'operations') is distinct from 'array' then raise exception 'TAILOR_REPLICA_INVALID: Invalid operations'; end if;
  if jsonb_array_length(p_request->'operations') not between 1 and 500 then raise exception 'TAILOR_REPLICA_INVALID: A commit must contain 1-500 operations'; end if;
  select revision into v_revision from public.tailor_replica_state where singleton for update;
  v_fingerprint := md5(p_request::text);
  select fingerprint into v_saved from public.tailor_replica_requests where request_id = v_id;
  if found then
    if v_saved <> v_fingerprint then raise exception 'TAILOR_REPLICA_REQUEST_REUSED'; end if;
    -- Replay returns the current authoritative snapshot, never reapplying a mutation.
    return public.tailor_replica_snapshot();
  end if;
  if v_revision <> (p_request->>'expectedRevision')::bigint then raise exception 'TAILOR_REPLICA_CONFLICT'; end if;
  select coalesce(jsonb_agg(data),'[]'::jsonb) into v_before_tasks from public.tailor_replica_documents where collection = 'priority_tasks';
  for v_operation in select value from jsonb_array_elements(p_request->'operations') loop
    if jsonb_typeof(v_operation) <> 'object' or not v_operation ?& array['collection','id','kind'] or
      exists(select 1 from jsonb_object_keys(v_operation) k where k not in ('collection','id','kind','data')) then raise exception 'TAILOR_REPLICA_INVALID: Invalid operation'; end if;
    v_collection := v_operation->>'collection';
    v_document_id := v_operation->>'id';
    v_kind := v_operation->>'kind';
    if jsonb_typeof(v_operation->'collection') <> 'string' or jsonb_typeof(v_operation->'kind') <> 'string' or jsonb_typeof(v_operation->'id') <> 'string' or
      v_collection not in ('ledger','priority_tasks','config') or v_kind not in ('set','update','delete') or
      v_document_id !~ '^[A-Za-z0-9_-]{1,128}$' or (v_collection = 'config' and v_document_id <> 'setup') then raise exception 'TAILOR_REPLICA_INVALID: Invalid operation collection, id or kind'; end if;
    if v_collection || '/' || v_document_id = any(v_seen) then raise exception 'TAILOR_REPLICA_INVALID: Combine changes to a document into one operation'; end if;
    v_seen := array_append(v_seen,v_collection || '/' || v_document_id);
    select data into v_previous from public.tailor_replica_documents where collection=v_collection and id=v_document_id;
    if v_kind = 'delete' then
      if v_operation ? 'data' then raise exception 'TAILOR_REPLICA_INVALID: Delete operations must not contain data'; end if;
      if v_previous is null then raise exception 'TAILOR_REPLICA_INVALID: Document no longer exists'; end if;
      delete from public.tailor_replica_documents where collection=v_collection and id=v_document_id;
      continue;
    end if;
    if jsonb_typeof(v_operation->'data') is distinct from 'object' then raise exception 'TAILOR_REPLICA_INVALID: Document data must be an object'; end if;
    if v_kind = 'update' and v_previous is null then raise exception 'TAILOR_REPLICA_INVALID: Document no longer exists'; end if;
    if v_kind = 'set' and v_previous is not null and v_collection <> 'config' then raise exception 'TAILOR_REPLICA_INVALID: Document already exists; use update'; end if;
    v_next := case when v_kind = 'update' then v_previous || (v_operation->'data') else v_operation->'data' end;
    perform public.tailor_replica_validate_document(v_collection,v_next);
    if v_collection = 'priority_tasks' and v_previous is not null then
      if v_next->>'product' <> v_previous->>'product' or v_next->>'size' <> v_previous->>'size' or
        (v_next->>'quantity')::numeric > (v_previous->>'quantity')::numeric then
        raise exception 'TAILOR_REPLICA_INVALID: A source task cannot change product or size, or increase quantity';
      end if;
      if v_previous->>'status' in ('completed','cancelled') and v_next <> v_previous then raise exception 'TAILOR_REPLICA_INVALID: A closed task cannot be changed'; end if;
    end if;
    if v_collection = 'ledger' and v_previous is not null and v_previous->>'type' <> v_next->>'type' then raise exception 'TAILOR_REPLICA_INVALID: Ledger entry type cannot change'; end if;
    if v_collection = 'priority_tasks' and v_previous is null then
      v_new_tasks := v_new_tasks || jsonb_build_array(v_next);
    end if;
    if v_collection = 'ledger' and v_previous is null and v_next->>'type' = 'production' and v_next->>'workType' = 'Cut' then
      for v_size in select * from jsonb_each(v_next->'sizes') loop
        v_cut_sizes := v_cut_sizes || jsonb_build_array(jsonb_build_object('product',v_next->>'product','size',v_size.key,'quantity',v_size.value,
          'platform',coalesce(v_next->>'platform',''),'orderNumber',coalesce(v_next->>'orderNumber','')));
      end loop;
    end if;
    insert into public.tailor_replica_documents(collection,id,data,updated_by)
      values(v_collection,v_document_id,v_next,p_actor)
      on conflict (collection,id) do update set data=excluded.data,updated_at=now(),updated_by=excluded.updated_by;
  end loop;
  -- Starting, dropping, splitting, changing fields, cancelling and completing
  -- cannot manufacture pieces. Only new Cut ledger work can add Stitch work.
  if exists (
    with after_tasks as (
      select data->>'product' product,data->>'size' size,sum((data->>'quantity')::numeric) quantity
      from public.tailor_replica_documents where collection='priority_tasks' group by 1,2
    ), before_tasks as (
      select value->>'product' product,value->>'size' size,sum((value->>'quantity')::numeric) quantity
      from jsonb_array_elements(v_before_tasks) group by 1,2
    ), cut_sizes as (
      select value->>'product' product,value->>'size' size,sum((value->>'quantity')::numeric) quantity
      from jsonb_array_elements(v_cut_sizes) group by 1,2
    )
    select 1 from after_tasks a left join before_tasks b using(product,size) left join cut_sizes c using(product,size)
    where a.quantity > coalesce(b.quantity,0)+coalesce(c.quantity,0)
  ) then raise exception 'TAILOR_REPLICA_INVALID: Task split exceeds the source quantity or Cut ledger work'; end if;
  if exists (
    with cut_sizes as (
      select value->>'product' product,value->>'size' size,value->>'platform' platform,value->>'orderNumber' order_number,sum((value->>'quantity')::numeric) quantity
      from jsonb_array_elements(v_cut_sizes) group by 1,2,3,4
    ), spawned as (
      select value->>'product' product,value->>'size' size,coalesce(value->>'platform','') platform,coalesce(value->>'orderNumber','') order_number,sum((value->>'quantity')::numeric) quantity
      from jsonb_array_elements(v_new_tasks)
      where value->>'workType'='Stitch' and value->>'status'='pending' and (value->>'pieceRate')::numeric=120
      group by 1,2,3,4
    )
    select 1 from cut_sizes c left join spawned s using(product,size,platform,order_number)
    where c.quantity > coalesce(s.quantity,0)
  ) then raise exception 'TAILOR_REPLICA_INVALID: New Cut logs require matching pending Stitch tasks at the original 120 rate in the same commit'; end if;
  update public.tailor_replica_state set revision=revision+1 where singleton returning revision into v_revision;
  insert into public.tailor_replica_requests(request_id,fingerprint,revision,actor) values(v_id,v_fingerprint,v_revision,p_actor);
  return public.tailor_replica_snapshot();
end;
$$;
revoke all on function public.tailor_replica_validate_document(text,jsonb) from public,anon,authenticated,service_role;
revoke all on function public.tailor_replica_snapshot() from public,anon,authenticated;
revoke all on function public.tailor_replica_commit(jsonb,text) from public,anon,authenticated;
grant execute on function public.tailor_replica_snapshot() to service_role;
grant execute on function public.tailor_replica_commit(jsonb,text) to service_role;

commit;
