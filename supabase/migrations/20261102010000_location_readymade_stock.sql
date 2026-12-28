begin;
set local lock_timeout = '15s';
set local statement_timeout = '120s';

-- Reconcile identities, not estimates. A failed preflight rolls back this entire migration.
lock table public.fabrics, public.fc_fabrics, public.inventory_units, public.inventory_events,
  public.inventory_operations in access exclusive mode;

create table if not exists public.location_readymade_reconciliations (
  product_id text not null,
  size text not null,
  online_before numeric not null,
  physical_fc numeric not null,
  physical_br numeric not null,
  shared_transit numeric not null,
  online_after numeric not null,
  approved_adjustment numeric not null default 0 check (approved_adjustment >= 0),
  reconciliation_basis text not null default 'preserve_total' check (reconciliation_basis in ('preserve_total','active_barcode_locations')),
  reconciled_at timestamptz not null default now(),
  primary key(product_id,size),
  check (online_before + approved_adjustment = online_after + physical_fc + physical_br + shared_transit),
  check (online_after >= 0)
);
create table if not exists public.location_readymade_installation (
  version integer primary key check(version=1),
  installed_at timestamptz not null default now()
);
alter table public.location_readymade_reconciliations enable row level security;
alter table public.location_readymade_installation enable row level security;
revoke all on public.location_readymade_reconciliations, public.location_readymade_installation from public,anon,authenticated;
grant select on public.location_readymade_reconciliations, public.location_readymade_installation to service_role;

create unique index if not exists location_readymade_branch_source
  on public.fc_fabrics(store_id,(data->>'sourceFabricId'))
  where data->>'locationInventoryVersion'='1';

do $backfill$
#variable_conflict use_column
declare
  r record; b public.fc_fabrics%rowtype; f public.fabrics%rowtype;
  pieces jsonb; before_qty numeric; after_qty numeric; online_tracked numeric;
  conflicts integer; aliases integer; total_pieces numeric;
  barcode_authoritative boolean:=coalesce(current_setting('poshakh.location_reconciliation',true),'')='active_barcode_locations';
begin
  if exists(select 1 from public.location_readymade_installation) then return; end if;
  if exists(
    select 1 from public.fc_fabrics b join public.fabrics f on f.id::text=b.data->>'sourceFabricId'
    where lower(coalesce(f.type,''))<>'fabric' and b.store_id in ('fc','br')
    and (coalesce((b.data->>'quantity')::numeric,0)<>0
      or exists(select 1 from jsonb_each_text(coalesce(b.data->'stockBreakdown',b.data->'sizeBreakdown','{}')) where value::numeric<>0))
  ) then raise exception 'Existing source-linked branch quantities require manual reconciliation; no stock changed'; end if;
  select count(*) into aliases from (
    select b.store_id,b.data->>'sourceFabricId' from public.fc_fabrics b
      join public.fabrics f on f.id::text=b.data->>'sourceFabricId'
      where lower(coalesce(f.type,''))<>'fabric' and b.store_id in ('fc','br')
      group by 1,2 having count(*)>1
  ) duplicates;
  if aliases>0 then raise exception 'Ambiguous source-linked branch aliases: %; no stock changed',aliases; end if;
  if exists(select 1 from public.inventory_units u join public.fabrics f on f.id::text=u.product_id
    where lower(coalesce(f.type,''))<>'fabric' and u.location_type in ('online','fc','br')
    and u.current_quantity>0 and u.status not in ('sold','lost','finished')
    and (u.unit_type not in ('outfit','accessory','other') or u.current_quantity<>1 or u.archived_at is not null))
  then raise exception 'Non-piece or archived active identities require manual reconciliation; no stock changed'; end if;
  if exists(select 1 from public.inventory_units u join public.fabrics f on f.id::text=u.product_id
    where lower(coalesce(f.type,''))<>'fabric' and u.status='in_transit' and u.current_quantity>0
    and not exists(select 1 from public.inventory_events e where e.inventory_unit_id=u.id
      and e.event_type='transfer_out' and e.reference_type='inventory_operation'))
  then raise exception 'Unverified incoming readymade transfers require manual reconciliation; no stock changed'; end if;

  insert into public.location_readymade_reconciliations(product_id,size,online_before,physical_fc,physical_br,shared_transit,online_after,approved_adjustment,reconciliation_basis)
  with identities as (
    select u.product_id,coalesce(u.size,'quantity') size,u.location_type,u.current_quantity,
      u.status,
      (select e.metadata->>'sharedReadymade'='true' and e.from_location_type in ('online','fc','br')
        and e.to_location_type in ('online','fc','br')
        from public.inventory_events e where e.inventory_unit_id=u.id and e.event_type='transfer_out'
        order by e.occurred_at desc,e.id desc limit 1) shared_transit
    from public.inventory_units u join public.fabrics f on f.id::text=u.product_id
    where lower(coalesce(f.type,''))<>'fabric' and u.current_quantity>0
      and u.status not in ('sold','lost','finished')
      and coalesce(u.metadata->>'stockExcludedUntilInspection','false')<>'true'
  ), physical as (
    select product_id,size,
      coalesce(sum(current_quantity) filter(where location_type='fc' and status<>'in_transit'),0) fc,
      coalesce(sum(current_quantity) filter(where location_type='br' and status<>'in_transit'),0) br,
      coalesce(sum(current_quantity) filter(where location_type='online' and status<>'in_transit'),0) online,
      coalesce(sum(current_quantity) filter(where status='in_transit' and shared_transit),0) transit
    from identities group by 1,2
  )
  select p.product_id,p.size,coalesce((f."stockBreakdown"->>p.size)::numeric,0),p.fc,p.br,p.transit,
    coalesce((f."stockBreakdown"->>p.size)::numeric,0)-p.fc-p.br-p.transit
      + case when barcode_authoritative then greatest(0,p.fc+p.br+p.transit+p.online-coalesce((f."stockBreakdown"->>p.size)::numeric,0)) else 0 end,
    case when barcode_authoritative then greatest(0,p.fc+p.br+p.transit+p.online-coalesce((f."stockBreakdown"->>p.size)::numeric,0)) else 0 end,
    case when barcode_authoritative then 'active_barcode_locations' else 'preserve_total' end
    from physical p join public.fabrics f on f.id::text=p.product_id
    where p.fc+p.br+p.transit>0;

  -- The table constraint above also prevents a negative online quantity.
  select count(*) into conflicts from public.location_readymade_reconciliations r
  where r.online_after < coalesce((select sum(u.current_quantity) from public.inventory_units u
    where u.product_id=r.product_id and coalesce(u.size,'quantity')=r.size and u.location_type='online'
      and u.status not in ('sold','lost','finished','in_transit') and u.current_quantity>0
      and coalesce(u.metadata->>'stockExcludedUntilInspection','false')<>'true'),0)
    or r.online_after < coalesce((select sum(c.quantity) from public.tailor_stock_commitments c
      where c.product_id=r.product_id and c.size=r.size),0);
  if conflicts>0 then raise exception 'Online identities or commitments conflict in % product/size groups; no stock changed',conflicts; end if;

  for r in select product_id,location,sum(quantity) quantity,jsonb_object_agg(size,quantity) breakdown
    from (
      select product_id,size,'fc' location,physical_fc quantity from public.location_readymade_reconciliations where physical_fc>0
      union all select product_id,size,'br',physical_br from public.location_readymade_reconciliations where physical_br>0
    ) physical group by product_id,location
  loop
    select * into f from public.fabrics where id::text=r.product_id;
    select * into b from public.fc_fabrics where store_id=r.location and data->>'sourceFabricId'=r.product_id;
    if not found then
      insert into public.fc_fabrics(id,store_id,data) values(gen_random_uuid(),r.location,
        (to_jsonb(f)-array['id','stockBreakdown','currentLength','updatedAt']) ||
        jsonb_build_object('sourceFabricId',r.product_id,'itemType',coalesce(nullif(f."productCategory",''),case when lower(f.type)='jewellery' then 'Accessories' else f.type end),'locationInventoryVersion',1,
          'stockMeters',0,'quantity',r.quantity,'stockBreakdown',r.breakdown,'sizeBreakdown',r.breakdown));
    else
      update public.fc_fabrics set data=(to_jsonb(f)-array['id','stockBreakdown','currentLength','updatedAt']) || data ||
        jsonb_build_object('sourceFabricId',r.product_id,'itemType',coalesce(nullif(b.data->>'itemType',''),nullif(f."productCategory",''),case when lower(f.type)='jewellery' then 'Accessories' else f.type end),'locationInventoryVersion',1,
          'stockMeters',0,'quantity',r.quantity,'stockBreakdown',r.breakdown,'sizeBreakdown',r.breakdown) where id=b.id;
    end if;
  end loop;
  for r in select * from public.location_readymade_reconciliations loop
    update public.fabrics set "stockBreakdown"=jsonb_set(coalesce("stockBreakdown",'{}'),array[r.size],to_jsonb(r.online_after),true)
      where id::text=r.product_id;
    select coalesce(sum((coalesce(b.data->'stockBreakdown',b.data->'sizeBreakdown')->>r.size)::numeric),0)
      into total_pieces from public.fc_fabrics b where b.store_id in ('fc','br') and b.data->>'sourceFabricId'=r.product_id;
    if total_pieces+r.online_after+r.shared_transit<>r.online_before+r.approved_adjustment then
      raise exception 'Location quantity reconciliation failed; no stock changed';
    end if;
  end loop;
  insert into public.location_readymade_installation(version) values(1);
end;
$backfill$;

-- Retain fabric/external-location behavior, but route canonical readymades by location.
do $rename$
begin
  if to_regprocedure('public.inventory_adjust_balance_before_locations(text,text,text,text,numeric,boolean)') is null then
    alter function public.inventory_adjust_balance(text,text,text,text,numeric,boolean) rename to inventory_adjust_balance_before_locations;
  end if;
end;
$rename$;

create or replace function public.inventory_adjust_balance(p_product_id text,p_location text,p_location_id text,p_size text,p_amount numeric,p_fabric boolean)
returns void language plpgsql security definer set search_path=public as $$
declare
  f public.fabrics%rowtype; b public.fc_fabrics%rowtype;
  canonical text:=p_product_id; stock_size text:=coalesce(nullif(p_size,''),'quantity');
  breakdown jsonb; next_qty numeric; matches integer;
begin
  select * into b from public.fc_fabrics where id::text=p_product_id;
  if found and nullif(b.data->>'sourceFabricId','') is not null
    and exists(select 1 from public.fabrics where id::text=b.data->>'sourceFabricId' and lower(coalesce(type,''))<>'fabric')
  then canonical:=b.data->>'sourceFabricId'; end if;
  perform pg_advisory_xact_lock(hashtextextended('barcode-product:'||canonical,0));
  select * into f from public.fabrics where id::text=canonical for update;
  if f.id is not null and not p_fabric and lower(coalesce(f.type,''))<>'fabric' and p_location in ('fc','br') then
    select count(*) into matches from public.fc_fabrics where store_id=p_location
      and (id::text=canonical or data->>'sourceFabricId'=canonical);
    if matches>1 then raise exception 'Ambiguous historical stock identity; reconcile before checkout'; end if;
    select * into b from public.fc_fabrics where store_id=p_location
      and (id::text=canonical or data->>'sourceFabricId'=canonical) for update;
    if not found then
      if p_amount<0 then raise exception 'Branch stock item not found'; end if;
      insert into public.fc_fabrics(id,store_id,data) values(gen_random_uuid(),p_location,
        (to_jsonb(f)-array['id','stockBreakdown','currentLength','updatedAt']) ||
        jsonb_build_object('sourceFabricId',canonical,'itemType',coalesce(nullif(f."productCategory",''),case when lower(f.type)='jewellery' then 'Accessories' else f.type end),'locationInventoryVersion',1,
          'quantity',0,'stockMeters',0,'stockBreakdown','{}'::jsonb,'sizeBreakdown','{}'::jsonb)) returning * into b;
    end if;
    breakdown:=coalesce(b.data->'stockBreakdown',b.data->'sizeBreakdown','{}');
    next_qty:=coalesce((breakdown->>stock_size)::numeric,0)+p_amount;
    if next_qty<0 or next_qty<>trunc(next_qty) then raise exception 'Insufficient branch pieces or invalid quantity'; end if;
    breakdown:=jsonb_set(breakdown,array[stock_size],to_jsonb(next_qty),true);
    update public.fc_fabrics set data=data || jsonb_build_object('stockBreakdown',breakdown,'sizeBreakdown',breakdown,
      'quantity',(select sum(value::numeric) from jsonb_each_text(breakdown))) where id=b.id;
  else
    perform public.inventory_adjust_balance_before_locations(canonical,p_location,p_location_id,p_size,p_amount,p_fabric);
  end if;
end;
$$;
revoke all on function public.inventory_adjust_balance(text,text,text,text,numeric,boolean),
  public.inventory_adjust_balance_before_locations(text,text,text,text,numeric,boolean) from public,anon,authenticated;

create or replace function public.location_readymade_checkout_line(p_line jsonb,p_store text)
returns jsonb language plpgsql stable security definer set search_path=public as $$
declare source text; branch_id text; matches integer;
begin
  if p_line->>'stockId' not like 'online_outfit:%' or p_line is null then return p_line; end if;
  source:=substring(p_line->>'stockId' from 15);
  select count(*),min(id::text) into matches,branch_id from public.fc_fabrics
    where store_id=p_store and data->>'sourceFabricId'=source;
  if matches>1 then raise exception 'Ambiguous historical stock identity; reconcile before editing'; end if;
  if matches=1 and exists(select 1 from public.fc_fabrics where id::text=branch_id and data->>'locationInventoryVersion'='1') then
    return p_line || jsonb_build_object('stockId','fc_fab:'||branch_id,'productId',branch_id,'stockSource',p_store);
  end if;
  return p_line;
end;
$$;
revoke all on function public.location_readymade_checkout_line(jsonb,text) from public,anon,authenticated;

-- Exact, checked amendments retain previously installed financial/audit logic and wrappers.
create function public.location_readymade_patch(p_function regprocedure,p_old text,p_new text)
returns void language plpgsql set search_path=public as $$
declare definition text:=pg_get_functiondef(p_function);
begin
  if strpos(definition,p_new)>0 and strpos(definition,p_old)=0 then return; end if;
  if strpos(definition,p_old)=0 then raise exception 'Expected location amendment not found in %',p_function; end if;
  execute replace(definition,p_old,p_new);
end;
$$;

select public.location_readymade_patch(
  'public.universal_inventory_operation(uuid,text,jsonb,text,text,text,text,text,numeric,text,text,jsonb)',
  $old$if shared and unit.location_type in ('online','fc','br') and destination in ('online','fc','br') then
        if coalesce((product."stockBreakdown"->>coalesce(unit.size,'quantity'))::numeric,0) < coalesce((select sum(quantity) from public.tailor_stock_commitments where product_id=unit.product_id and size=coalesce(unit.size,'quantity')),0)+1 then raise exception 'Stock is reserved for online orders'; end if;
      else
        perform public.inventory_adjust_balance(unit.product_id,unit.location_type,unit.location_id,unit.size,-unit.current_quantity,fabric);
      end if;$old$,
  $new$perform public.inventory_adjust_balance(unit.product_id,unit.location_type,unit.location_id,unit.size,-unit.current_quantity,fabric);$new$);
select public.location_readymade_patch(
  'public.universal_inventory_operation(uuid,text,jsonb,text,text,text,text,text,numeric,text,text,jsonb)',
  $old$if not (shared and transfer_event.from_location_type in ('online','fc','br') and unit.location_type in ('online','fc','br')) then
        perform public.inventory_adjust_balance(unit.product_id,unit.location_type,unit.location_id,unit.size,unit.current_quantity,fabric);
      end if;$old$,
  $new$perform public.inventory_adjust_balance(unit.product_id,unit.location_type,unit.location_id,unit.size,unit.current_quantity,fabric);$new$);

select public.location_readymade_patch('public.unified_checkout_labels(jsonb,text,text)',
  $old$category := lower(coalesce(branch.data->>'itemType','other'));$old$,
  $new$category := lower(coalesce(branch.data->>'productCategory',branch.data->>'itemType','other'));$new$);
select public.location_readymade_patch('public.unified_checkout_labels(jsonb,text,text)',
  $old$if shared then
    perform pg_advisory_xact_lock$old$,
  $new$if shared then
    raise exception 'Online inventory cannot be billed at a physical branch; select received branch stock';
    perform pg_advisory_xact_lock$new$);
select public.location_readymade_patch('public.unified_checkout_labels(jsonb,text,text)',
  $old$or exists(select 1 from public.fabrics where id::text=alias_id and lower(coalesce(type,''))<>'fabric')$old$,
  $new$or (exists(select 1 from public.fabrics where id::text=alias_id and lower(coalesce(type,''))<>'fabric')
        and coalesce(branch.data->>'locationInventoryVersion','')<>'1')$new$);
select public.location_readymade_patch('public.unified_checkout_labels(jsonb,text,text)',
  $old$kind := case when category='fabric' then 'fabric_roll' when category='accessory' then 'accessory' else 'other' end;$old$,
  $new$kind := case when category='fabric' then 'fabric_roll' when category='accessory' then 'accessory'
      when branch.data->>'locationInventoryVersion'='1' then 'outfit' else 'other' end;$new$);
select public.location_readymade_patch('public.unified_checkout_labels(jsonb,text,text)',
  $old$p_product_id=>product_id,p_size=>stock_size,$old$,
  $new$p_product_id=>case when branch.data->>'locationInventoryVersion'='1' then coalesce(alias_id,product_id) else product_id end,p_size=>stock_size,$new$);
select public.location_readymade_patch('public.unified_checkout_labels(jsonb,text,text)',
  $old$and (case when shared then u.location_type in ('online','fc','br') else u.location_type=p_store end)$old$,
  $new$and u.location_type=p_store and u.status<>'in_transit'
      and coalesce(u.metadata->>'stockExcludedUntilInspection','false')<>'true'$new$);

create function public.location_readymade_patch_pattern(p_function regprocedure,p_pattern text,p_new text)
returns void language plpgsql set search_path=public as $$
declare definition text:=pg_get_functiondef(p_function); anchor text[]; matches integer;
begin
  if strpos(definition,p_new)>0 then return; end if;
  select count(*) into matches from regexp_matches(definition,p_pattern,'gi');
  if matches<>1 then raise exception 'Expected unique location amendment not found in %',p_function; end if;
  anchor:=regexp_match(definition,'('||p_pattern||')','i');
  execute replace(definition,anchor[1],p_new);
end;
$$;

select public.location_readymade_patch_pattern('public.master_offline_sell_readymades(uuid,text,text,text,jsonb,numeric,text,text,text)',
  $old$\mif\M\s+shared_product\s+\mthen\M\s+select\s+\*\s+into\s+product$old$,
  $new$if shared_product then
      raise exception 'Online inventory cannot be billed at a physical branch; select received branch stock';
      select * into product$new$);
select public.location_readymade_patch_pattern('public.master_offline_sell_readymades(uuid,text,text,text,jsonb,numeric,text,text,text)',
  $old$\mif\M\s+price\s*<=\s*0\s+or\s+price::text$old$,
  $new$if not shared_product and branch.data->>'locationInventoryVersion'='1'
      and (select count(*) from public.fc_fabrics where store_id=p_store_id
        and data->>'sourceFabricId'=branch.data->>'sourceFabricId')<>1 then
      raise exception 'Ambiguous historical stock identity; reconcile before checkout';
    end if;
    if price<=0 or price::text$new$);

-- Historical shared sales already deducted their online pool. A confirmed physical
-- return adds only to the branch; no second online deduction or financial rewrite.
select public.location_readymade_patch('public.cancel_offline_order_before_unified(uuid,text,text,text,boolean,boolean,text,text)',
  $old$update public.fabrics set "stockBreakdown"=jsonb_set(coalesce("stockBreakdown",'{}'),array[size],to_jsonb(coalesce(("stockBreakdown"->>size)::numeric,0)+quantity)),"updatedAt"=now() where id=product.id;$old$,
  $new$perform public.inventory_adjust_balance(product.id::text,store,null,size,quantity,false);$new$);

-- Normalize only working line copies; the original before_data audit stays exact.
select public.location_readymade_patch('public.edit_unified_offline_order_before_business_dates(jsonb,text,text)',
  $old$select value into new_line from jsonb_array_elements(p_request->'items') where value->>'id'=return_id;$old$,
  $new$select value into new_line from jsonb_array_elements(p_request->'items') where value->>'id'=return_id;
    if old_line->>'stockId'=new_line->>'stockId' then new_line:=public.location_readymade_checkout_line(new_line,store); end if;
    old_line:=public.location_readymade_checkout_line(old_line,store);$new$);
select public.location_readymade_patch('public.edit_unified_offline_order_before_business_dates(jsonb,text,text)',
  $old$select value into new_line from jsonb_array_elements(p_request->'items') where value->>'id'=old_line->>'id';$old$,
  $new$select value into new_line from jsonb_array_elements(p_request->'items') where value->>'id'=old_line->>'id';
    if old_line->>'stockId'=new_line->>'stockId' then new_line:=public.location_readymade_checkout_line(new_line,store); end if;
    old_line:=public.location_readymade_checkout_line(old_line,store);$new$);
select public.location_readymade_patch('public.edit_unified_offline_order_before_business_dates(jsonb,text,text)',
  $old$select value into old_line from jsonb_array_elements(previous->'items') where value->>'id'=line->>'id';$old$,
  $new$select value into old_line from jsonb_array_elements(previous->'items') where value->>'id'=line->>'id';
    if old_line->>'stockId'=line->>'stockId' then line:=public.location_readymade_checkout_line(line,store); end if;
    old_line:=public.location_readymade_checkout_line(old_line,store);$new$);

select public.location_readymade_patch('public.register_inventory_labels(jsonb,text)',
  $old$label_product_id := label->>'productId';
    label_location :=$old$,
  $new$label_product_id := label->>'productId';
    select * into branch from public.fc_fabrics where id::text=label_product_id
      and store_id=label->>'locationType' and data->>'locationInventoryVersion'='1';
    if found then label_product_id:=branch.data->>'sourceFabricId'; end if;
    perform pg_advisory_xact_lock(hashtextextended('barcode-product:'||label_product_id,0));
    label_location :=$new$);
select public.location_readymade_patch('public.register_inventory_labels(jsonb,text)',
  $old$label_location in ('online','fc','br');$old$,
  $new$label_location='online';$new$);
select public.location_readymade_patch('public.register_inventory_labels(jsonb,text)',
  $old$and coalesce(size,'quantity') = stock_size and location_type in ('online','fc','br')$old$,
  $new$and coalesce(size,'quantity') = stock_size and location_type='online'$new$);
select public.location_readymade_patch('public.register_inventory_labels(jsonb,text)',
  $old$where id::text = label_product_id and store_id = label_location for update;$old$,
  $new$where (id::text = label_product_id or data->>'sourceFabricId'=label_product_id) and store_id = label_location order by created_at limit 1 for update;$new$);
select public.location_readymade_patch('public.register_inventory_labels(jsonb,text)',
  $old$if not found then raise exception 'Branch stock item not found'; end if;
      capacity :=$old$,
  $new$if not found then raise exception 'Branch stock item not found'; end if;
      if branch.data->>'locationInventoryVersion'='1' then
        label_product_id:=branch.data->>'sourceFabricId';
        stock_size:=coalesce(stock_size,'quantity');
        if (select count(*) from public.fc_fabrics where store_id=label_location and data->>'sourceFabricId'=label_product_id)<>1 then
          raise exception 'Ambiguous historical stock identity; reconcile before labeling';
        end if;
      end if;
      capacity :=$new$);
select public.location_readymade_patch('public.register_inventory_labels(jsonb,text)',
  $old$and status not in ('sold','dispatched','lost','finished');$old$,
  $new$and status not in ('sold','dispatched','lost','finished','in_transit')
        and coalesce(metadata->>'stockExcludedUntilInspection','false')<>'true';$new$);

select public.location_readymade_patch(
  'public.universal_stock_receipt(uuid,text,text,text,numeric,text,text,text,uuid,numeric)',
  $old$select * into product from public.fabrics where id::text=p_product_id for update;$old$,
  $new$select * into branch from public.fc_fabrics where id::text=p_product_id and data->>'locationInventoryVersion'='1';
  if found then p_product_id:=branch.data->>'sourceFabricId'; end if;
  select * into product from public.fabrics where id::text=p_product_id for update;$new$);

-- The retired shared-only RPC must not provide a back door into online stock.
do $legacy$
declare f regprocedure; definition text;
begin
  select p.oid::regprocedure into f from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname='fc_sell_online_stock';
  if f is not null then
    definition:=pg_get_functiondef(f);
    if strpos(definition,'Online inventory cannot be billed')=0 then
      execute regexp_replace(definition,'\m[Bb][Ee][Gg][Ii][Nn]\M',
        'begin raise exception ''Online inventory cannot be billed at a physical branch; select received branch stock'';');
    end if;
  end if;
end;
$legacy$;

drop function public.location_readymade_patch(regprocedure,text,text);
drop function public.location_readymade_patch_pattern(regprocedure,text,text);
notify pgrst,'reload schema';
commit;
