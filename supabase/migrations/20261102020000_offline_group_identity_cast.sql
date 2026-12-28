begin;
set local lock_timeout='5s';

-- Branch IDs can be UUID columns or legacy text columns. Compare as text without
-- rewriting any existing ID, inventory row, group, order or financial history.
do $patch$
declare
  definition text:=pg_get_functiondef('public.save_offline_product_group(uuid,text,text,numeric,text,text,jsonb,integer,text,text,text)'::regprocedure);
  member_cast text;
begin
  if strpos(definition,'affected_ids text[];')>0 then return; end if;
  if strpos(definition,'affected_ids uuid[];')=0
    or strpos(definition,'union select (m->>''id'')::uuid')=0 then
    raise exception 'Expected stock group identity implementation not found; no changes applied';
  end if;
  definition:=replace(definition,'member_id uuid;','member_id text;');
  definition:=replace(definition,'affected_ids uuid[];','affected_ids text[];');
  definition:=replace(definition,'select id from public.fc_fabrics where data->>''stockGroupId''=p_id::text',
    'select id::text as id from public.fc_fabrics where data->>''stockGroupId''=p_id::text');
  definition:=replace(definition,'union select (m->>''id'')::uuid','union select m->>''id''');
  definition:=replace(definition,'member_id := (member->>''id'')::uuid;','member_id := member->>''id'';');
  definition:=replace(definition,'where id=member_id','where id::text=member_id');
  definition:=replace(definition,'f.id=any(affected_ids)','f.id::text=any(affected_ids)');
  select case when a.atttypid='uuid'::regtype then 'member_id::uuid' else 'member_id' end into member_cast
    from pg_attribute a where a.attrelid='public.fc_fabrics'::regclass and a.attname='id' and not a.attisdropped;
  definition:=replace(definition,'values(member_id,p_store,','values('||member_cast||',p_store,');
  execute definition;
end;
$patch$;

notify pgrst,'reload schema';
commit;
