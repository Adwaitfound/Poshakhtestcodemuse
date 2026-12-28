create table if not exists public.inventory_barcode_replacements (
  inventory_unit_id uuid primary key references public.inventory_units(id),
  old_barcode text not null unique,
  new_barcode text not null unique,
  changed_by text not null,
  changed_at timestamptz not null default now()
);
alter table public.inventory_barcode_replacements enable row level security;
revoke all on public.inventory_barcode_replacements from anon,authenticated;
grant all on public.inventory_barcode_replacements to service_role;

create or replace function public.standardize_inventory_barcodes(p_actor text,p_dry_run boolean default true,p_expected_fingerprint text default null)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  unit public.inventory_units%rowtype;
  replacement text;
  mappings jsonb := '[]';
  fingerprint text;
begin
  if nullif(trim(p_actor),'') is null then raise exception 'Migration actor is required'; end if;
  perform pg_advisory_xact_lock(hashtextextended('universal-barcode-cutover',0));
  lock table public.inventory_units in share row exclusive mode;
  select md5(coalesce(string_agg(id::text || ':' || barcode,'|' order by id),'')) into fingerprint from public.inventory_units;
  if p_expected_fingerprint is not null and p_expected_fingerprint<>fingerprint then raise exception 'Barcode inventory changed since preview. Run preview again.'; end if;
  for unit in select * from public.inventory_units where barcode !~ '^POSH-U-[A-F0-9]{32}$' order by id for update loop
    replacement := 'POSH-U-' || upper(replace(unit.id::text,'-',''));
    if exists(select 1 from public.inventory_units where barcode=replacement and id<>unit.id) then
      raise exception 'New barcode collides with another unit: %',replacement;
    end if;
    if exists(select 1 from public.inventory_barcode_replacements where inventory_unit_id=unit.id and (old_barcode<>unit.barcode or new_barcode<>replacement)) then
      raise exception 'Unit barcode changed after an earlier conversion. Review the migration history.';
    end if;
    mappings := mappings || jsonb_build_array(jsonb_build_object('unitId',unit.id,'oldBarcode',unit.barcode,'barcode',replacement,
      'itemName',unit.item_name,'sku',unit.sku,'size',unit.size,'status',unit.status,'locationType',unit.location_type,'locationId',unit.location_id,
      'needsPhysicalLabel',unit.current_quantity>0 and unit.status not in ('sold','lost','finished')));
    if not p_dry_run then
      insert into public.inventory_barcode_replacements(inventory_unit_id,old_barcode,new_barcode,changed_by)
        values(unit.id,unit.barcode,replacement,p_actor) on conflict(inventory_unit_id) do nothing;
      update public.inventory_units set barcode=replacement,
        metadata=metadata || jsonb_build_object('barcodeVersion',2,'labelAttached',false,'replacementLabelRequired',unit.current_quantity>0 and unit.status not in ('sold','lost','finished'))
        where id=unit.id;
    end if;
  end loop;
  return jsonb_build_object('dryRun',p_dry_run,'fingerprint',fingerprint,'count',jsonb_array_length(mappings),'mappings',mappings);
end;
$$;
revoke all on function public.standardize_inventory_barcodes(text,boolean,text) from public,anon,authenticated;
grant execute on function public.standardize_inventory_barcodes(text,boolean,text) to service_role;