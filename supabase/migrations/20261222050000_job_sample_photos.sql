-- Customer sample garment photos (up to four per stitching card) for the tailor copy.
begin;
set local lock_timeout = '5s';
do $patch$
declare definition text; updated text;
begin
  definition := pg_get_functiondef('public.unified_checkout_job(jsonb,jsonb)'::regprocedure);
  updated := replace(definition, $old$array['addons','designPhotos','measurementPhotos','customerFabricPhotos'] loop$old$,
    $new$array['addons','designPhotos','measurementPhotos','customerFabricPhotos','samplePhotos'] loop$new$);
  updated := replace(updated, $old$if field='customerFabricPhotos' and not (p_job ? field) then continue; end if;$old$,
    $new$if field in ('customerFabricPhotos','samplePhotos') and not (p_job ? field) then continue; end if;$new$);
  if updated=definition or strpos(updated, $s$field in ('customerFabricPhotos','samplePhotos')$s$)=0 then raise exception 'Unexpected checkout job validator'; end if;
  execute updated;

  definition := pg_get_functiondef('public.update_unified_offline_order_before_business_dates(jsonb,text,text)'::regprocedure);
  updated := replace(definition, $old$'instructions','designPhotos','measurementPhotos','measurementBook'))$old$,
    $new$'instructions','designPhotos','measurementPhotos','measurementBook','samplePhotos'))$new$);
  if updated=definition then raise exception 'Unexpected job update allowlist'; end if;
  execute updated;

  definition := pg_get_functiondef('public.edit_unified_offline_order_before_business_dates(jsonb,text,text)'::regprocedure);
  updated := replace(definition, $old$'measurementPhotos','customerFabricPhotos','measurementBook',$old$,
    $new$'measurementPhotos','customerFabricPhotos','measurementBook','samplePhotos',$new$);
  if updated=definition then raise exception 'Unexpected correction allowlist'; end if;
  execute updated;

  definition := pg_get_functiondef('public.offline_order_cache_list_data()'::regprocedure);
  updated := replace(definition, $old$'customerFabricPhotos','measurementBook','sourceImageUrl']$old$,
    $new$'customerFabricPhotos','measurementBook','sourceImageUrl','samplePhotos']$new$);
  if updated=definition then raise exception 'Unexpected list cache projection'; end if;
  execute updated;
end;
$patch$;
notify pgrst, 'reload schema';
commit;
