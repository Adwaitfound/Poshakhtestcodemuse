begin;

do $$
declare
  definition text := pg_get_functiondef('public.tailor_write_document(text,text,jsonb,boolean,text)'::regprocedure);
  protected_fields text := 'array[''inventoryVersion'', ''costSnapshot'', ''inventoryReceived'', ''dispatchBasis'', ''stockEventId'']';
  editable_fields text := 'array[''qcStatus'', ''imageUrls'', ''note'', ''date'', ''timestamp'']';
  anchor text := 'if previous is null then document := document || jsonb_build_object(''inventoryVersion'', 1); end if;';
begin
  if position('jsonb_build_object(''floorDeliveredAt'', clock_timestamp())' in definition) > 0 then
    return;
  end if;
  if position(protected_fields in definition) = 0 or position(editable_fields in definition) = 0 or position(anchor in definition) = 0 then
    raise exception 'Unexpected Tailor writer definition; handover timing migration cannot be applied';
  end if;
  definition := replace(definition, protected_fields, 'array[''inventoryVersion'', ''costSnapshot'', ''inventoryReceived'', ''dispatchBasis'', ''stockEventId'', ''floorDeliveredAt'']');
  definition := replace(definition, editable_fields, 'array[''qcStatus'', ''imageUrls'', ''note'', ''date'', ''timestamp'', ''floorDeliveredAt'']');
  definition := replace(definition, anchor, anchor || E'\n' || $timing$
  if p_collection = 'ledger' and document->>'type' = 'production' and document->>'qcStatus' = 'approved'
    and coalesce(previous->>'qcStatus', '') <> 'approved' and nullif(previous->>'floorDeliveredAt', '') is null then
    document := document || jsonb_build_object('floorDeliveredAt', clock_timestamp());
  end if;
  $timing$);
  execute definition;
end $$;

notify pgrst, 'reload schema';
commit;