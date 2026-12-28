begin;
set local lock_timeout = '5s';

-- Existing installations use either text or UUID stock IDs. Keep their column type.
do $$
declare
  signature text;
  definition text;
begin
  foreach signature in array array[
    'public.save_offline_stock_group(uuid,text,text,numeric,text,text,jsonb,integer,text,text)',
    'public.save_offline_product_group(uuid,text,text,numeric,text,text,jsonb,integer,text,text,text)'
  ] loop
    definition := pg_get_functiondef(signature::regprocedure);
    if position('affected_ids text[];' in definition)>0
      and position('member_id public.fc_fabrics.id%type;' in definition)>0 then
      continue;
    end if;
    if position('member_id uuid;' in definition)=0 or position('affected_ids uuid[];' in definition)=0
      or position('union select (m->>''id'')::uuid' in definition)=0 then
      raise exception 'Unexpected stock group function definition: %; no changes applied',signature;
    end if;
    definition := replace(definition,'member_id uuid;','member_id public.fc_fabrics.id%type;');
    definition := replace(definition,'affected_ids uuid[];','affected_ids text[];');
    definition := replace(definition,'select id from public.fc_fabrics where data->>''stockGroupId''=p_id::text',
      'select id::text as id from public.fc_fabrics where data->>''stockGroupId''=p_id::text');
    definition := replace(definition,'union select (m->>''id'')::uuid','union select m->>''id''');
    definition := replace(definition,'member_id := (member->>''id'')::uuid;','member_id := member->>''id'';');
    definition := replace(definition,'f.id=any(affected_ids)','f.id::text=any(affected_ids)');
    execute definition;
  end loop;
end;
$$;
commit;
