begin;
set local lock_timeout = '5s';

do $copy$
declare definition text; updated text;
begin
  if to_regprocedure('public.validate_measurement_book_v1(jsonb)') is not null then
    raise exception 'Measurement book v1 validator already exists';
  end if;
  definition := pg_get_functiondef('public.validate_measurement_book(jsonb)'::regprocedure);
  updated := replace(definition, 'public.validate_measurement_book(', 'public.validate_measurement_book_v1(');
  if updated = definition then raise exception 'Unexpected measurement book validator'; end if;
  execute updated;
end;
$copy$;
revoke all on function public.validate_measurement_book_v1(jsonb) from public, anon, authenticated, service_role;

create or replace function public.validate_measurement_book(book jsonb)
returns void language plpgsql set search_path=public as $$
declare layer jsonb; item jsonb; field text; ids text[] := array[]::text[]; n numeric;
begin
  if book->'version' = '1'::jsonb then
    perform public.validate_measurement_book_v1(book);
    return;
  end if;
  if book->'version' is distinct from '2'::jsonb or book->>'layout' is distinct from 'landscape' then
    raise exception 'Invalid measurement book version';
  end if;
  perform public.validate_measurement_book_v1(jsonb_set(book, '{version}', '1'::jsonb));
  if jsonb_typeof(book->'layers') is distinct from 'array' or jsonb_typeof(book->'texts') is distinct from 'array' then
    raise exception 'Invalid drawing layers';
  end if;
  if jsonb_array_length(book->'layers') not between 1 and 8 or jsonb_array_length(book->'texts') > 100 then
    raise exception 'Too many drawing layers or text items';
  end if;
  for layer in select value from jsonb_array_elements(book->'layers') loop
    if jsonb_typeof(layer) is distinct from 'object' or jsonb_typeof(layer->'id') is distinct from 'string'
      or coalesce(layer->>'id','') !~ '^[a-z0-9-]{1,32}$' or layer->>'id' = any(ids)
      or jsonb_typeof(layer->'name') is distinct from 'string' or length(layer->>'name') > 50
      or length(trim(layer->>'name')) = 0 or jsonb_typeof(layer->'visible') is distinct from 'boolean' then
      raise exception 'Invalid drawing layer';
    end if;
    ids := array_append(ids, layer->>'id');
  end loop;
  for item in select value from jsonb_array_elements(book->'strokes') union all select value from jsonb_array_elements(book->'images') loop
    if jsonb_typeof(item->'layerId') is distinct from 'string' or not (item->>'layerId' = any(ids)) then
      raise exception 'Invalid drawing item layer';
    end if;
  end loop;
  for item in select value from jsonb_array_elements(book->'images') loop
    if item ? 'rotation' and (jsonb_typeof(item->'rotation') is distinct from 'number' or (item->>'rotation')::numeric not between -180 and 180) then
      raise exception 'Invalid image rotation';
    end if;
  end loop;
  for item in select value from jsonb_array_elements(book->'texts') loop
    if jsonb_typeof(item) is distinct from 'object' or jsonb_typeof(item->'text') is distinct from 'string'
      or length(trim(item->>'text')) = 0 or length(item->>'text') > 200 or item->>'text' ~ E'[\\r\\n]'
      or jsonb_typeof(item->'color') is distinct from 'string' or coalesce(item->>'color','') !~* '^#[0-9a-f]{6}$'
      or jsonb_typeof(item->'layerId') is distinct from 'string' or not (item->>'layerId' = any(ids)) then
      raise exception 'Invalid drawing text';
    end if;
    foreach field in array array['x','y','size','rotation'] loop
      if jsonb_typeof(item->field) is distinct from 'number' then raise exception 'Invalid drawing text position'; end if;
      n := (item->>field)::numeric;
      if n < (case when field = 'size' then 8 when field = 'rotation' then -180 else 0 end)
        or n > (case when field = 'size' then 150 when field = 'rotation' then 180 else 1000 end) then
        raise exception 'Invalid drawing text position';
      end if;
    end loop;
  end loop;
end;
$$;
revoke all on function public.validate_measurement_book(jsonb) from public, anon, authenticated, service_role;

create function public.measurement_book_v2_ready()
returns boolean language sql stable set search_path=public as $$ select true $$;
revoke all on function public.measurement_book_v2_ready() from public, anon, authenticated;
grant execute on function public.measurement_book_v2_ready() to service_role;
commit;
