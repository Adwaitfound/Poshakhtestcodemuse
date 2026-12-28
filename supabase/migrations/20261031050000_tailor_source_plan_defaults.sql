begin;
set local lock_timeout='5s';
do $migration$
declare definition text; old_check text; new_check text;
begin
  definition:=pg_get_functiondef('public.tailor_production_costing_workspace()'::regprocedure);
  if position('''lengthRequiredPerOutfit'',f."lengthRequiredPerOutfit"' in definition)=0 then raise exception 'Unexpected costing workspace definition'; end if;
  definition:=replace(definition,'''lengthRequiredPerOutfit'',f."lengthRequiredPerOutfit"',
    '''lengthRequiredPerOutfit'',f."lengthRequiredPerOutfit",''stitchingCost'',to_jsonb(f)->''stitchingCost'',''cuttingCost'',to_jsonb(f)->''cuttingCost''');
  execute definition;
  definition:=pg_get_functiondef('public.tailor_production_costing_commit(jsonb,text,text)'::regprocedure);
  old_check:='if source->>''productId'' is distinct from product.id::text then raise exception ''Source task requires the exact outfit ID; review its product mapping first''; end if;';
  new_check:='if coalesce(nullif(source->>''productId'',''''),nullif(source->>''product_id'','''')) is not null then
    if coalesce(nullif(source->>''productId'',''''),nullif(source->>''product_id'','''')) is distinct from product.id::text
      then raise exception ''Source task requires the exact outfit ID; review its product mapping first''; end if;
  elsif btrim(coalesce(source->>''product'',source->>''product_name'','''')) <> btrim(product.name)
    or (select count(*) from fabrics f where lower(coalesce(f.type,''''))<>''fabric''
      and btrim(f.name)=btrim(coalesce(source->>''product'',source->>''product_name'','''')))<>1
  then raise exception ''Source task requires a unique exact outfit name; review its product mapping first''; end if;';
  if position(old_check in definition)=0 then raise exception 'Unexpected source mapping definition'; end if;
  execute replace(definition,old_check,new_check);
end $migration$;
commit;
