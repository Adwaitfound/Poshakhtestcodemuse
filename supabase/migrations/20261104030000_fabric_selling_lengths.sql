begin;
set local lock_timeout = '5s';

create table public.fabric_selling_defaults (
  product_id text not null,
  location_type text not null check (location_type in ('online','fc','br')),
  mode text not null check (mode in ('metre','fixed')),
  length numeric(12,3),
  revision integer not null default 1,
  updated_at timestamptz not null default now(),
  updated_by text not null,
  primary key(product_id,location_type),
  check ((mode='metre' and length is null) or (mode='fixed' and length is not null and length>0 and length<=10000))
);
create table public.fabric_selling_requests (
  request_id uuid primary key,
  request jsonb not null,
  actor text not null,
  result jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.fabric_selling_defaults enable row level security;
alter table public.fabric_selling_requests enable row level security;
revoke all on public.fabric_selling_defaults,public.fabric_selling_requests from public,anon,authenticated;
grant all on public.fabric_selling_defaults,public.fabric_selling_requests to service_role;

create function public.guard_fixed_fabric_quantity()
returns trigger language plpgsql set search_path=public as $$
declare length numeric;
begin
  if new.metadata->>'fabricSellingMode'='fixed' then
    length := (new.metadata->>'fabricSellingLength')::numeric;
    if new.unit_type<>'fabric_cut' or length is null or length<=0 or length>10000
      or length<>round(length,3) or new.current_quantity not in (0,length) then
      raise exception 'Fixed fabric pieces must be sold or returned in full. Change the piece to by-metre before cutting it.';
    end if;
  end if;
  return new;
end;
$$;
create trigger inventory_fixed_fabric_quantity before insert or update on public.inventory_units
  for each row execute function public.guard_fixed_fabric_quantity();

create function public.manage_fabric_selling(p_request jsonb,p_actor text,p_role text,p_allowed_stores text[])
returns jsonb language plpgsql security definer set search_path=public as $$
<<selling>>
declare
  request_id uuid := (p_request->>'requestId')::uuid;
  action text := p_request->>'action';
  product_id text := p_request->>'productId';
  store text := p_request->>'storeId';
  mode text := p_request->>'mode';
  length numeric := (p_request->>'length')::numeric;
  copies integer := (p_request->>'copies')::integer;
  existing public.fabric_selling_requests%rowtype;
  profile public.fabric_selling_defaults%rowtype;
  unit public.inventory_units%rowtype;
  child public.inventory_units%rowtype;
  result jsonb;
  children jsonb := '[]';
  alias_id text;
  identity_id text;
  i integer;
begin
  if p_role not in ('admin','owner','fc') or p_role is null or nullif(trim(p_actor),'') is null then raise exception 'Inventory access required'; end if;
  if request_id is null or store is null or not (store=any(coalesce(p_allowed_stores,array[]::text[])))
    or store not in ('online','fc','br') then raise exception 'Store access required'; end if;
  perform pg_advisory_xact_lock(hashtextextended('fabric-selling-request:'||request_id::text,0));
  select * into existing from public.fabric_selling_requests where fabric_selling_requests.request_id=selling.request_id;
  if found then
    if existing.request<>p_request or existing.actor<>p_actor then raise exception 'Request ID already used for a different change'; end if;
    return existing.result;
  end if;
  if product_id is null or length(product_id)>200 then raise exception 'Product is required'; end if;
  if store='online' then
    perform pg_advisory_xact_lock(hashtextextended('barcode-product:'||product_id,0));
    perform 1 from public.fabrics where id::text=product_id and lower(type)='fabric' for update;
  else
    select nullif(data->>'sourceFabricId','') into alias_id from public.fc_fabrics where id::text=product_id and store_id=store and lower(data->>'itemType')='fabric' for update;
  end if;
  if not found then raise exception 'Fabric does not belong to this store'; end if;
  if store<>'online' then
    for identity_id in select distinct identity from unnest(array[product_id,alias_id]) identity where identity is not null order by identity loop
      perform pg_advisory_xact_lock(hashtextextended('barcode-product:'||identity_id,0));
    end loop;
    if alias_id is not null and alias_id<>product_id and exists(select 1 from public.fc_fabrics f where f.store_id=store and f.id::text<>product_id
      and (f.id::text=alias_id or f.data->>'sourceFabricId'=alias_id)) then
      raise exception 'Ambiguous historical fabric identity; reconcile stock before changing labels';
    end if;
  end if;
  if action not in ('default','unit','split') or action is null then raise exception 'Invalid fabric selling action'; end if;
  if action in ('default','unit') then
    if mode is null or mode not in ('metre','fixed') or (mode='metre' and length is not null)
      or (mode='fixed' and (length is null or length<=0 or length>10000 or length<>round(length,3) or length::text in ('NaN','Infinity','-Infinity'))) then
      raise exception 'Choose by metre or a positive fixed length (up to 3 decimal places)';
    end if;
  end if;
  if action='default' then
    select * into profile from public.fabric_selling_defaults d where d.product_id=selling.product_id and d.location_type=store for update;
    if coalesce(profile.revision,0) is distinct from (p_request->>'expectedRevision')::integer then raise exception 'Selling default changed. Refresh and retry.'; end if;
    insert into public.fabric_selling_defaults as d(product_id,location_type,mode,length,updated_by)
      values(product_id,store,mode,length,p_actor)
      on conflict on constraint fabric_selling_defaults_pkey do update set mode=excluded.mode,length=excluded.length,
        revision=d.revision+1,updated_at=now(),updated_by=excluded.updated_by
      returning * into profile;
    result := jsonb_build_object('profile',to_jsonb(profile));
  else
    select * into unit from public.inventory_units u where u.barcode=p_request->>'barcode' for update;
    if not found or unit.product_id is null or unit.product_id not in (product_id,coalesce(alias_id,product_id)) or unit.location_type<>store or unit.location_id is not null
      or unit.unit_type not in ('fabric_roll','fabric_cut') or unit.archived_at is not null
      or unit.status not in ('available','back_room','on_rack') or unit.current_quantity<=0 then raise exception 'Fabric barcode is not available in this store'; end if;
    if unit.updated_at is distinct from (p_request->>'expectedUpdatedAt')::timestamptz
      or unit.current_quantity is distinct from (p_request->>'expectedQuantity')::numeric then raise exception 'Fabric stock changed. Refresh before changing its length.'; end if;
    if action='unit' then
      if mode='fixed' and length<>unit.current_quantity then raise exception 'For a shorter piece, use Split into pieces. A whole-piece label must match its actual metres.'; end if;
      update public.inventory_units set unit_type=case when mode='fixed' then 'fabric_cut' else 'fabric_roll' end,
        metadata=(metadata-array['fabricSellingMode','fabricSellingLength'])||jsonb_build_object('fabricSellingMode',mode)
          ||case when mode='fixed' then jsonb_build_object('fabricSellingLength',length) else '{}'::jsonb end
        where id=unit.id returning * into unit;
      perform public.record_inventory_event(p_barcode=>unit.barcode,p_event_type=>'label_reprinted',
        p_reference_type=>'fabric_selling',p_reference_id=>request_id::text,p_performed_by=>p_actor,
        p_reason=>'Changed fabric selling mode; reprint the physical label',
        p_metadata=>jsonb_build_object('mode',mode,'length',length));
      result := jsonb_build_object('units',jsonb_build_array(to_jsonb(unit)));
    else
      if length is null or length<=0 or length>10000 or length<>round(length,3) or length::text in ('NaN','Infinity','-Infinity')
        or copies is null or copies<1 or copies>500 or copies*length>unit.current_quantity then raise exception 'Choose 1 to 500 pieces within the remaining roll length'; end if;
      if unit.metadata->>'fabricSellingMode'='fixed' or unit.unit_type='fabric_cut' then raise exception 'Change this piece to by-metre before splitting it'; end if;
      perform public.record_inventory_event(p_barcode=>unit.barcode,p_event_type=>case when copies*length=unit.current_quantity then 'finished' else 'quantity_adjustment' end,
        p_quantity_delta=>-copies*length,p_reference_type=>'fabric_split',p_reference_id=>request_id::text,p_performed_by=>p_actor,
        p_reason=>'Identified pre-cut fabric pieces; total stock unchanged',
        p_metadata=>jsonb_build_object('aggregateSynced',true,'length',length,'copies',copies));
      for i in 1..copies loop
        child := public.create_inventory_unit(p_barcode=>'POSH-U-'||gen_random_uuid()::text,p_unit_type=>'fabric_cut',
          p_item_name=>unit.item_name,p_product_id=>unit.product_id,p_sku=>unit.sku,p_color=>unit.color,
          p_original_quantity=>length,p_unit_of_measure=>'m',p_location_type=>unit.location_type,
          p_location_name=>unit.location_name,p_performed_by=>p_actor,
          p_metadata=>(unit.metadata-array['fabricSellingMode','fabricSellingLength'])||jsonb_build_object(
            'source','fabric_split','sourceBarcode',unit.barcode,'fabricSellingMode','fixed','fabricSellingLength',length,'requestId',request_id));
        update public.inventory_units set unit_cost=unit.unit_cost,cost_status=unit.cost_status,purchase_invoice_id=unit.purchase_invoice_id,
          interstore_invoice_id=unit.interstore_invoice_id,created_at=unit.created_at
          where id=child.id;
        children := children||jsonb_build_array(to_jsonb(child));
      end loop;
      result := jsonb_build_object('units',children,'remaining',unit.current_quantity-copies*length);
    end if;
  end if;
  insert into public.fabric_selling_requests values(request_id,p_request,p_actor,result,now());
  return result;
end;
$$;
revoke all on function public.manage_fabric_selling(jsonb,text,text,text[]) from public,anon,authenticated;
grant execute on function public.manage_fabric_selling(jsonb,text,text,text[]) to service_role;

alter function public.register_inventory_labels(jsonb,text) rename to register_inventory_labels_before_selling_lengths;
create function public.register_inventory_labels(p_labels jsonb,p_actor text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare result jsonb; entry jsonb; unit public.inventory_units%rowtype; output jsonb := '[]';
begin
  result := public.register_inventory_labels_before_selling_lengths(p_labels,p_actor);
  for entry in select value from jsonb_array_elements(result) loop
    select * into unit from public.inventory_units where id=(entry->>'id')::uuid for update;
    if unit.unit_type='fabric_cut' and not (unit.metadata ? 'fabricSellingMode') and unit.current_quantity>0 then
      update public.inventory_units set metadata=metadata||jsonb_build_object('fabricSellingMode','fixed','fabricSellingLength',unit.current_quantity)
        where id=unit.id returning * into unit;
    end if;
    output := output||jsonb_build_array(to_jsonb(unit));
  end loop;
  return output;
end;
$$;
revoke all on function public.register_inventory_labels_before_selling_lengths(jsonb,text) from public,anon,authenticated,service_role;
revoke all on function public.register_inventory_labels(jsonb,text) from public,anon,authenticated;
grant execute on function public.register_inventory_labels(jsonb,text) to service_role;

alter function public.unified_checkout_labels(jsonb,text,text) rename to unified_checkout_labels_before_selling_lengths;
do $patch$
declare definition text;
begin
  select pg_get_functiondef('public.unified_checkout_labels_before_selling_lengths(jsonb,text,text)'::regprocedure) into definition;
  if position('and not (labels ? u.barcode)' in definition)=0 then raise exception 'Checkout allocation guard changed; review migration'; end if;
  definition := replace(definition,'and not (labels ? u.barcode)',
    'and not (labels ? u.barcode) and (u.unit_type<>''fabric_cut'' or u.current_quantity<=remaining)');
  execute definition;
end;
$patch$;
create function public.unified_checkout_labels(p_line jsonb,p_store text,p_actor text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare result jsonb; allocation jsonb; unit public.inventory_units%rowtype;
begin
  result := public.unified_checkout_labels_before_selling_lengths(p_line,p_store,p_actor);
  for allocation in select value from jsonb_array_elements(result->'allocations') loop
    select * into unit from public.inventory_units where barcode=allocation->>'barcode' for update;
    if (unit.unit_type='fabric_cut' or unit.metadata->>'fabricSellingMode'='fixed')
      and (allocation->>'qty')::numeric<>unit.current_quantity then
      raise exception 'Fixed fabric pieces must be sold in full. Scan the matching piece or use a by-metre roll.';
    end if;
  end loop;
  return result;
end;
$$;
revoke all on function public.unified_checkout_labels_before_selling_lengths(jsonb,text,text) from public,anon,authenticated,service_role;
revoke all on function public.unified_checkout_labels(jsonb,text,text) from public,anon,authenticated,service_role;

notify pgrst,'reload schema';
commit;
