begin;
set local lock_timeout = '5s';

-- Samples are unnamed until stitched: QC-approved Tailor Floor work can be sent to
-- Samples instead of Online stock. Pay is recorded; sellable stock is added only
-- when the sample is renamed and added to Inventory from the Samples screen.
do $$
declare definition text;
  strip_anchor text := E'(p_data-array[''inventoryReceived'',''inventoryVersion'',''taskStockWorkflow'',''taskStockReceived'',''costSnapshot'',''floorDeliveredAt''])';
  stock_anchor text := E'    if document->>''workType''<>''Cut'' and previous->>''taskStockReceived'' is distinct from ''true'' then';
  reject_anchor text := E'  if previous->>''taskStockReceived''=''true'' and document->>''qcStatus''<>''approved'' then raise exception ''Received stock cannot be rejected; use an explicit stock correction''; end if;';
begin
  definition := pg_get_functiondef('public.tailor_write_task_document(text,text,jsonb,boolean,text)'::regprocedure);
  if position(strip_anchor in definition) = 0 or position(stock_anchor in definition) = 0 or position(reject_anchor in definition) = 0 then
    raise exception 'Tailor sample routing anchors missing';
  end if;
  definition := replace(definition, strip_anchor,
    E'(p_data-array[''inventoryReceived'',''inventoryVersion'',''taskStockWorkflow'',''taskStockReceived'',''costSnapshot'',''floorDeliveredAt'',''sampleId''])');
  definition := replace(definition, stock_anchor,
    E'    if document->>''workType''<>''Cut'' and previous->>''taskStockReceived'' is distinct from ''true'' and nullif(document->>''sampleId'','''') is null then');
  definition := replace(definition, reject_anchor, reject_anchor ||
    E'\n  if nullif(previous->>''sampleId'','''') is not null and document->>''qcStatus''<>''approved'' then raise exception ''Entries sent to Samples cannot be rejected''; end if;');
  execute definition;
end;
$$;

create or replace function public.tailor_send_to_samples(p_id text, p_image_url text, p_actor text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare previous jsonb; document jsonb; sample_id text := 'tailor-'||p_id; label text;
begin
  perform pg_advisory_xact_lock(hashtextextended('floor:ledger:'||p_id,0));
  select data into previous from tailor_floor_documents where collection_name='ledger' and document_id=p_id for update;
  if previous is null then raise exception 'Ledger entry not found'; end if;
  if previous->>'sampleId' = sample_id then return previous||jsonb_build_object('id',p_id); end if;
  if previous ? 'voidedAt' or previous->>'type' is distinct from 'production' then raise exception 'Only production entries can be sent to Samples'; end if;
  if previous->>'taskStockWorkflow' is distinct from '2' then raise exception 'Older entries cannot be sent to Samples'; end if;
  if coalesce(previous->>'qcStatus','pending') not in ('pending','rejected') then raise exception 'Only pending entries can be sent to Samples'; end if;
  if previous->>'taskStockReceived'='true' or exists(select 1 from tailor_task_stock_receipts where ledger_id=p_id) then raise exception 'Stock was already recorded for this entry'; end if;
  if previous->>'workType'='Cut' then raise exception 'Cut-only work cannot be sent to Samples'; end if;
  if previous->>'platform' in ('BR','FC') then raise exception 'BR/FC entries are approved as store work, not Samples'; end if;
  if p_image_url is not null and (length(p_image_url)>4096 or p_image_url !~ '^https://[^[:space:]]+$') then raise exception 'Invalid sample photo URL'; end if;

  update tailor_floor_documents set data=data||jsonb_build_object('sampleId',sample_id),updated_at=now()
    where collection_name='ledger' and document_id=p_id;
  -- Reuses the normal QC approval checks (photos, rates); sampleId skips sellable stock.
  document := tailor_write_task_document('ledger',p_id,'{"qcStatus":"approved"}'::jsonb,true,p_actor);
  update tailor_floor_documents set data=data||jsonb_build_object('floorDeliveredAt',now(),'sentToSamplesAt',now(),'sentToSamplesBy',p_actor),updated_at=now()
    where collection_name='ledger' and document_id=p_id;

  label := nullif(btrim(previous->>'product'),'');
  insert into samples(id,name,type,"sampleStatus",source,"tailorName","tailorCost","stitchingCost","stockBreakdown","imageUrl",
    "receivedDate","addedBy","createdBy","createdAt",created_at,"updatedAt",notes,data)
  values(sample_id,
    'Unnamed sample · '||coalesce(previous->>'tailor','Tailor')||' · '||coalesce(left(previous->>'date',10),to_char(now(),'YYYY-MM-DD')),
    'outfit','pending','tailor_floor',previous->>'tailor',(previous->>'amount')::numeric,(previous->>'pieceRate')::numeric,
    previous->'sizes',p_image_url,coalesce(left(previous->>'date',10),to_char(now(),'YYYY-MM-DD')),p_actor,p_actor,now(),now(),now(),
    case when label is null then 'Stitched on Tailor Floor' else 'Stitched on Tailor Floor (logged as "'||label||'")' end,
    jsonb_build_object('tailorLedgerId',p_id,'tailor',previous->>'tailor','loggedProduct',label,'platform',previous->>'platform',
      'orderNumber',previous->>'orderNumber','totalPieces',previous->'totalPieces','sizes',previous->'sizes','workType',previous->>'workType',
      'stitchedOn',previous->>'date','sentBy',p_actor,'sentAt',now()))
  on conflict (id) do nothing;
  return (select data from tailor_floor_documents where collection_name='ledger' and document_id=p_id)||jsonb_build_object('id',p_id);
end;
$$;
revoke all on function public.tailor_send_to_samples(text,text,text) from public,anon,authenticated;
grant execute on function public.tailor_send_to_samples(text,text,text) to service_role;

notify pgrst,'reload schema';
commit;
