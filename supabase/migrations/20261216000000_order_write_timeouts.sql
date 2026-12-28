-- Large orders (inline photos) can take several seconds to save; trusted server routes use
-- service_role, so give it room instead of inheriting authenticator's 8s limits.
alter role service_role set statement_timeout = '60s';
alter role service_role set lock_timeout = '30s';

begin;
do $patch$
declare definition text; updated text;
begin
  definition := pg_get_functiondef('public.offline_order_cache_list_data()'::regprocedure);
  updated := replace(definition, $old$'customerFabricPhotos','measurementBook'])$old$,
    $new$'customerFabricPhotos','measurementBook','sourceImageUrl']) ||
        case when jsonb_typeof(value->'materials')='array' then jsonb_build_object('materials',
          (select coalesce(jsonb_agg(material-'sourceImageUrl'),'[]'::jsonb)
            from jsonb_array_elements(value->'materials') material))
          else '{}'::jsonb end$new$);
  if updated=definition then raise exception 'Unexpected list cache projection'; end if;
  execute updated;
end;
$patch$;

set local session_replication_role = replica;
update public.offline_orders set list_data = jsonb_set(list_data, '{garments}', (
  select coalesce(jsonb_agg((garment-'sourceImageUrl') ||
    case when jsonb_typeof(garment->'materials')='array' then jsonb_build_object('materials',
      (select coalesce(jsonb_agg(material-'sourceImageUrl'),'[]'::jsonb)
        from jsonb_array_elements(garment->'materials') material))
      else '{}'::jsonb end order by position),'[]'::jsonb)
  from jsonb_array_elements(list_data->'garments') with ordinality entries(garment, position)))
where jsonb_typeof(list_data->'garments')='array' and strpos(list_data::text, 'sourceImageUrl')>0;
commit;

notify pgrst, 'reload config';
