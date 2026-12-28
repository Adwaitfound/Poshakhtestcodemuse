begin;
set local lock_timeout='5s';

do $patch$
declare
  definition text := pg_get_functiondef('public.remove_offline_variation_stock(uuid,text,text,text,numeric,numeric,text,text)'::regprocedure);
  old_guard text := $old$if nullif(branch.data->>'stockGroupId','') is null or coalesce(branch.data->>'itemType','Fabric')='Fabric'
    or coalesce((branch.data->>'stockMeters')::numeric,0)<>0 then raise exception 'Choose a grouped piece/set variation'; end if;$old$;
  new_guard text := $new$if coalesce(branch.data->>'itemType','Fabric')='Fabric'
    or coalesce((branch.data->>'stockMeters')::numeric,0)<>0 then raise exception 'Choose a piece-based stock item'; end if;$new$;
  old_breakdown text := $old$breakdown := coalesce(branch.data->'stockBreakdown',branch.data->'sizeBreakdown','{}'::jsonb);$old$;
  new_breakdown text := $new$breakdown := coalesce(nullif(branch.data->'stockBreakdown','{}'::jsonb),branch.data->'sizeBreakdown','{}'::jsonb);$new$;
  old_identity text := $old$identities := array[p_product_id,coalesce(branch.data->>'sourceFabricId',p_product_id)];$old$;
  new_identity text := $new$identities := array[p_product_id,coalesce(nullif(branch.data->>'sourceFabricId',''),p_product_id)];
  if (select count(*) from public.fc_fabrics where store_id=p_location
    and (id::text=any(identities) or data->>'sourceFabricId'=any(identities)))>1 then
    raise exception 'Ambiguous store stock identity; reconcile before removing';
  end if;
  -- Transfers can retain another branch's barcode identity for this same item.
  identities := identities || array(select id::text from public.fc_fabrics
    where data->>'sourceFabricId'=identities[2] and not(id::text=any(identities)) order by id::text);$new$;
begin
  if strpos(definition,new_guard)>0 and strpos(definition,new_breakdown)>0 and strpos(definition,new_identity)>0 then return; end if;
  if strpos(definition,old_guard)=0 or strpos(definition,old_breakdown)=0 or strpos(definition,old_identity)=0 then
    raise exception 'Expected size-removal implementation not found; no changes applied';
  end if;
  definition := replace(definition,old_guard,new_guard);
  definition := replace(definition,old_breakdown,new_breakdown);
  definition := replace(definition,old_identity,new_identity);
  definition := replace(definition,$old$coalesce(branch.data->>'sourceFabricId',p_product_id)<>identities[2]$old$,
    $new$coalesce(nullif(branch.data->>'sourceFabricId',''),p_product_id)<>identities[2]$new$);
  execute definition;
end;
$patch$;

revoke all on function public.remove_offline_variation_stock(uuid,text,text,text,numeric,numeric,text,text) from public,anon,authenticated;
grant execute on function public.remove_offline_variation_stock(uuid,text,text,text,numeric,numeric,text,text) to service_role;
notify pgrst,'reload schema';
commit;
