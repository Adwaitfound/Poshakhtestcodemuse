begin;
set local lock_timeout='5s';

create function public.validate_measurement_book(book jsonb)
returns void language plpgsql set search_path=public as $$
declare stroke jsonb; point jsonb; image jsonb; field text; n numeric; total_points integer := 0;
begin
  if jsonb_typeof(book) is distinct from 'object' or length(book::text)>4000000
    or book->'version' is distinct from '1'::jsonb
    or coalesce(book->>'background','') not in ('blank','lined','garment')
    or jsonb_typeof(book->'strokes') is distinct from 'array'
    or jsonb_typeof(book->'images') is distinct from 'array' then
    raise exception 'Invalid measurement book';
  end if;
  if jsonb_array_length(book->'strokes')>500 or jsonb_array_length(book->'images')>4 then
    raise exception 'Measurement book is too large';
  end if;
  for stroke in select value from jsonb_array_elements(book->'strokes') loop
    if jsonb_typeof(stroke) is distinct from 'object' or coalesce(stroke->>'color','') !~* '^#[0-9a-f]{6}$'
      or jsonb_typeof(stroke->'width') is distinct from 'number'
      or jsonb_typeof(stroke->'points') is distinct from 'array' then raise exception 'Invalid book stroke'; end if;
    n := (stroke->>'width')::numeric;
    if n<1 or n>30 then raise exception 'Invalid book stroke width'; end if;
    total_points := total_points + jsonb_array_length(stroke->'points');
    if jsonb_array_length(stroke->'points')=0 or total_points>20000 then raise exception 'Invalid book stroke points'; end if;
    for point in select value from jsonb_array_elements(stroke->'points') loop
      if jsonb_typeof(point) is distinct from 'array' then raise exception 'Invalid book point'; end if;
      if jsonb_array_length(point)<>2 or jsonb_typeof(point->0) is distinct from 'number'
        or jsonb_typeof(point->1) is distinct from 'number' then raise exception 'Invalid book point'; end if;
      if (point->>0)::numeric not between 0 and 1000 or (point->>1)::numeric not between 0 and 1000 then raise exception 'Invalid book point'; end if;
    end loop;
  end loop;
  for image in select value from jsonb_array_elements(book->'images') loop
    if jsonb_typeof(image) is distinct from 'object' or jsonb_typeof(image->'src') is distinct from 'string'
      or length(image->>'src')>1000000
      or coalesce(image->>'src','') !~* '^(data:image/(jpeg|png|webp);base64,[a-z0-9+/=]+|https://[^[:space:]\\]+|/[^/[:space:]\\][^[:space:]\\]*)$'
      or jsonb_typeof(image->'label') is distinct from 'string' or length(image->>'label')>100 then
      raise exception 'Invalid book image';
    end if;
    foreach field in array array['x','y','width','height'] loop
      if jsonb_typeof(image->field) is distinct from 'number' then raise exception 'Invalid book image position'; end if;
      n := (image->>field)::numeric;
      if n < (case when field in ('width','height') then 1 else 0 end) or n>1000 then raise exception 'Invalid book image position'; end if;
    end loop;
    if (image->>'x')::numeric+(image->>'width')::numeric>1000
      or (image->>'y')::numeric+(image->>'height')::numeric>1000 then raise exception 'Book image outside page'; end if;
  end loop;
end;
$$;
revoke all on function public.validate_measurement_book(jsonb) from public,anon,authenticated,service_role;

create function public.measurement_book_ready()
returns boolean language sql stable set search_path=public as $$ select true $$;
revoke all on function public.measurement_book_ready() from public,anon,authenticated;
grant execute on function public.measurement_book_ready() to service_role;

do $patch$
declare definition text; updated text;
begin
  definition := pg_get_functiondef('public.unified_checkout_job(jsonb,jsonb)'::regprocedure);
  -- The exact anchor guards against silently accepting a new schema without validation.
  updated := replace(definition, $old$  fabric_qty := nullif(trim(coalesce(p_job->>'customerFabricQty','')),'');$old$,
    $new$  if p_job ? 'measurementBook' then perform public.validate_measurement_book(p_job->'measurementBook'); end if;
  fabric_qty := nullif(trim(coalesce(p_job->>'customerFabricQty','')),'');$new$);
  if updated=definition then raise exception 'Unexpected checkout job validator'; end if;
  execute updated;

  definition := pg_get_functiondef('public.update_unified_offline_order_before_business_dates(jsonb,text,text)'::regprocedure);
  updated := replace(definition, $old$'instructions','designPhotos','measurementPhotos'))$old$,
    $new$'instructions','designPhotos','measurementPhotos','measurementBook'))$new$);
  if updated=definition then raise exception 'Unexpected job update allowlist'; end if;
  execute updated;

  definition := pg_get_functiondef('public.edit_unified_offline_order_before_business_dates(jsonb,text,text)'::regprocedure);
  updated := replace(definition, $old$'addons','designPhotos','measurementPhotos','customerFabricPhotos',$old$,
    $new$'addons','designPhotos','measurementPhotos','customerFabricPhotos','measurementBook',$new$);
  if updated=definition then raise exception 'Unexpected correction allowlist'; end if;
  execute updated;

  definition := pg_get_functiondef('public.offline_order_cache_list_data()'::regprocedure);
  updated := replace(definition, $old$'designPhotos','measurementPhotos','fabricPhotoUrl','customerFabricPhotos'$old$,
    $new$'designPhotos','measurementPhotos','fabricPhotoUrl','customerFabricPhotos','measurementBook'$new$);
  if updated=definition then raise exception 'Unexpected list cache projection'; end if;
  execute updated;
end;
$patch$;
commit;
