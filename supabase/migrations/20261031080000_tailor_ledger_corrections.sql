create table public.tailor_ledger_corrections (
  id uuid primary key default gen_random_uuid(),
  ledger_id text not null,
  action text not null check (action in ('edit', 'void')),
  actor text not null,
  previous_data jsonb not null,
  corrected_data jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.tailor_ledger_corrections enable row level security;
revoke all on public.tailor_ledger_corrections from public, anon, authenticated, service_role;
grant select on public.tailor_ledger_corrections to service_role;

do $$
declare definition text;
  anchor text := E'  if previous is not null and (previous-array[''qcStatus'',''imageUrls'',''note'',''date'',''timestamp'']) is distinct from';
begin
  definition := pg_get_functiondef('public.tailor_write_task_document(text,text,jsonb,boolean,text)'::regprocedure);
  if position(anchor in definition) = 0 then raise exception 'Ledger correction writer anchor missing'; end if;
  definition := replace(definition, anchor,
    E'  if previous is not null and current_setting(''poshakh.ledger_correction'',true) is distinct from p_id and (previous-array[''qcStatus'',''imageUrls'',''note'',''date'',''timestamp'']) is distinct from');
  definition := replace(definition,
    '  if p_patch and previous is null then raise exception ''Document not found''; end if;',
    '  if p_patch and previous is null then raise exception ''Document not found''; end if;
  if previous ? ''voidedAt'' then raise exception ''Voided ledger entries cannot be changed or resubmitted''; end if;');
  execute definition;
end;
$$;

create or replace function public.tailor_guard_task_stock_receipt() returns trigger
language plpgsql set search_path=public as $$
begin
  if old.collection_name='ledger' and old.data ? 'voidedAt' then
    raise exception 'Voided ledger audit cannot be changed or deleted';
  end if;
  if tg_op='DELETE' and old.collection_name='ledger' and old.data->>'taskStockWorkflow'='2'
    and jsonb_array_length(coalesce(old.data->'sourceTasks','[]'::jsonb))>0 then
    raise exception 'Submitted task QC audit cannot be deleted; void the entry instead';
  end if;
  if old.collection_name='ledger' and old.data->>'taskStockReceived'='true'
    and exists(select 1 from tailor_task_stock_receipts where ledger_id=old.document_id) then
    if tg_op='DELETE' then raise exception 'Received task stock audit cannot be deleted'; end if;
    if current_setting('poshakh.ledger_correction',true)=old.document_id then
      if (old.data-array['pieceRate','amount','imageUrls','note','date','timestamp']) is distinct from
        (new.data-array['pieceRate','amount','imageUrls','note','date','timestamp']) then
        raise exception 'Received stock details are locked';
      end if;
    elsif (old.data-array['imageUrls','note','date','timestamp']) is distinct from
      (new.data-array['imageUrls','note','date','timestamp']) then
      raise exception 'Received task stock audit is locked';
    end if;
  end if;
  if tg_op='DELETE' then return old; else return new; end if;
end;
$$;

create function public.tailor_correct_ledger_entry(p_id text,p_updates jsonb,p_actor text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare previous jsonb; corrected jsonb; field text; approved boolean; product_name text;
begin
  perform pg_advisory_xact_lock(hashtextextended('floor:ledger:'||p_id,0));
  select data into previous from tailor_floor_documents where collection_name='ledger' and document_id=p_id for update;
  if previous is null then raise exception 'Ledger entry not found'; end if;
  if previous ? 'voidedAt' then raise exception 'Voided entry cannot be edited'; end if;
  if previous->>'type'<>'production' then
    return tailor_write_task_document('ledger',p_id,p_updates,true,p_actor);
  end if;
  if jsonb_typeof(p_updates) is distinct from 'object' or p_updates='{}'::jsonb then raise exception 'Entry corrections are required'; end if;
  approved := coalesce(previous->>'qcStatus'='approved',false) or coalesce(previous->>'taskStockReceived'='true',false) or coalesce(previous->>'inventoryVersion'='1',false);
  for field in select jsonb_object_keys(p_updates) loop
    if field not in ('productId','product','platform','orderNumber','workType','sizes','totalPieces','pieceRate','amount','tailor','imageUrls','note','date','timestamp','qcStatus') then
      raise exception 'Entry field cannot be corrected: %',field;
    end if;
    if approved and field not in ('pieceRate','amount','imageUrls','note','date','timestamp','qcStatus')
      and p_updates->field is distinct from previous->field then raise exception 'Approved stock details are locked'; end if;
  end loop;
  if p_updates ? 'qcStatus' and p_updates->'qcStatus' is distinct from previous->'qcStatus' then
    raise exception 'Use the separate QC approval action';
  end if;
  if p_updates ? 'pieceRate' and (jsonb_typeof(p_updates->'pieceRate') is distinct from 'number'
    or (p_updates->>'pieceRate')::numeric<0) then raise exception 'Invalid tailor rate'; end if;
  corrected := previous||p_updates;
  if not approved and nullif(corrected->>'productId','') is not null then
    select name into product_name from fabrics where id::text=corrected->>'productId' and type='outfit';
    if found and product_name is distinct from corrected->>'product' then
      raise exception 'Product name must match the selected inventory outfit';
    end if;
  end if;
  corrected := corrected||jsonb_build_object('amount',(corrected->>'totalPieces')::integer*(corrected->>'pieceRate')::numeric);
  perform set_config('poshakh.ledger_correction',p_id,true);
  perform tailor_write_task_document('ledger',p_id,p_updates||jsonb_build_object('amount',corrected->'amount'),true,p_actor);
  perform set_config('poshakh.ledger_correction','',true);
  select data into corrected from tailor_floor_documents where collection_name='ledger' and document_id=p_id;
  if corrected is distinct from previous then
    insert into tailor_ledger_corrections(ledger_id,action,actor,previous_data,corrected_data)
      values(p_id,'edit',p_actor,previous-'imageUrls',corrected-'imageUrls');
  end if;
  return corrected||jsonb_build_object('id',p_id);
end;
$$;

create function public.tailor_void_ledger_entry(p_id text,p_actor text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare previous jsonb; corrected jsonb;
begin
  perform pg_advisory_xact_lock(hashtextextended('floor:ledger:'||p_id,0));
  select data into previous from tailor_floor_documents where collection_name='ledger' and document_id=p_id for update;
  if previous is null then raise exception 'Ledger entry not found'; end if;
  if previous ? 'voidedAt' then return previous||jsonb_build_object('id',p_id); end if;
  if previous->>'type'='production' then
    if coalesce(previous->>'qcStatus','pending') not in ('pending','rejected')
      or previous->>'taskStockReceived'='true' or previous->>'inventoryVersion'='1'
      or exists(select 1 from tailor_task_stock_receipts where ledger_id=p_id) then
      raise exception 'Approved or stock-received entries cannot be deleted';
    end if;
    corrected:=previous||jsonb_build_object('voidedAt',now(),'voidedBy',p_actor,'qcStatus','voided','amount',0);
    update tailor_floor_documents set data=corrected,updated_at=now() where collection_name='ledger' and document_id=p_id;
    insert into tailor_ledger_corrections(ledger_id,action,actor,previous_data,corrected_data)
      values(p_id,'void',p_actor,previous-'imageUrls',corrected-'imageUrls');
    return corrected||jsonb_build_object('id',p_id);
  end if;
  delete from tailor_floor_documents where collection_name='ledger' and document_id=p_id;
  return jsonb_build_object('id',p_id,'deleted',true);
end;
$$;
revoke all on function public.tailor_correct_ledger_entry(text,jsonb,text),public.tailor_void_ledger_entry(text,text) from public,anon,authenticated;
grant execute on function public.tailor_correct_ledger_entry(text,jsonb,text),public.tailor_void_ledger_entry(text,text) to service_role;
notify pgrst, 'reload schema';
