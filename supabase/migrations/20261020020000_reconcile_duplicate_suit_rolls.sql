begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create or replace function public.reconcile_duplicate_suit_rolls(
  p_request_id uuid,
  p_barcodes jsonb,
  p_expected_invoice_id uuid,
  p_expected_cost numeric,
  p_expected_metres numeric,
  p_reason text,
  p_actor text,
  p_role text
) returns jsonb language plpgsql security definer set search_path=public as $$
declare
  saved public.inventory_operations%rowtype;
  request_data jsonb := jsonb_build_object('action','reconcile_duplicate_suit_rolls','barcodes',p_barcodes,'invoiceId',p_expected_invoice_id,'cost',p_expected_cost,'metres',p_expected_metres,'reason',p_reason,'actor',p_actor,'role',p_role);
  unit public.inventory_units%rowtype;
  branch public.fc_fabrics%rowtype;
  scanned_barcode text;
  result jsonb := '[]'::jsonb;
begin
  if p_role not in ('admin','owner') then raise exception 'Only administrators can reconcile stock'; end if;
  if nullif(trim(p_reason),'') is null then raise exception 'A reconciliation reason is required'; end if;
  if jsonb_typeof(p_barcodes) is distinct from 'array' or jsonb_array_length(p_barcodes) not between 1 and 20 then raise exception 'Select 1 to 20 verified barcode labels'; end if;
  if (select count(distinct value) from jsonb_array_elements_text(p_barcodes)) <> jsonb_array_length(p_barcodes) then raise exception 'Duplicate barcode in reconciliation request'; end if;
  perform pg_advisory_xact_lock(hashtextextended('inventory-operation:' || p_request_id,0));
  select * into saved from public.inventory_operations where id=p_request_id for update;
  if found then
    if saved.request is distinct from request_data then raise exception 'Reconciliation request ID belongs to a different correction'; end if;
    return public.inventory_current_operation_units(saved.result);
  end if;
  for scanned_barcode in select jsonb_array_elements_text(p_barcodes) order by 1 loop
    select * into unit from public.inventory_units where inventory_units.barcode=scanned_barcode for update;
    if not found or unit.unit_type not in ('fabric_roll','fabric_cut') or unit.unit_of_measure<>'m'
      or unit.status not in ('available','back_room') or unit.current_quantity<>p_expected_metres
      or unit.original_quantity<>p_expected_metres or unit.purchase_invoice_id is distinct from p_expected_invoice_id
      or unit.unit_cost is distinct from p_expected_cost then
      raise exception 'Barcode % differs from the verified duplicate-roll record; no reconciliation was applied',scanned_barcode;
    end if;
    select * into branch from public.fc_fabrics where id::text=unit.product_id and store_id=unit.location_type for update;
    if not found or lower(coalesce(branch.data->>'itemType',''))='fabric' or coalesce((branch.data->>'quantity')::numeric,0)<>1 then
      raise exception 'Barcode % is not attached to a one-piece, non-fabric FC/BR item; no reconciliation was applied',scanned_barcode;
    end if;
    if not exists(select 1 from public.inventory_units piece where piece.product_id=unit.product_id and piece.location_type=unit.location_type
      and piece.unit_type in ('outfit','accessory','other') and piece.unit_of_measure='piece' and piece.current_quantity=1
      and piece.status in ('available','back_room','on_rack') and piece.id<>unit.id) then
      raise exception 'Barcode % has no valid one-piece barcode for the suit; no reconciliation was applied',scanned_barcode;
    end if;
    if not exists(select 1 from public.inventory_events event where event.inventory_unit_id=unit.id and event.event_type='created')
      or exists(select 1 from public.inventory_events event where event.inventory_unit_id=unit.id and event.event_type<>'created') then
      raise exception 'Barcode % has prior stock movements; manual reconciliation is required',scanned_barcode;
    end if;
    perform public.inventory_adjust_balance(unit.product_id,unit.location_type,unit.location_id,unit.size,-unit.current_quantity,true);
    perform public.record_inventory_event(p_barcode=>scanned_barcode,p_event_type=>'lost',p_quantity_delta=>-unit.current_quantity,
      p_reference_type=>'inventory_reconciliation',p_reference_id=>p_request_id::text,p_performed_by=>p_actor,
      p_reason=>trim(p_reason),p_metadata=>jsonb_build_object('correction','duplicate erroneous fabric-roll registration','originalItemType',branch.data->>'itemType',
        'previousInvoiceId',unit.purchase_invoice_id,'previousUnitCost',unit.unit_cost,'previousQuantity',unit.current_quantity,'previousUnitOfMeasure',unit.unit_of_measure));
    update public.inventory_units set purchase_invoice_id=null,unit_cost=null,cost_status='none',
      metadata=coalesce(metadata,'{}') || jsonb_build_object('reconciledAt',now(),'reconciledBy',p_actor,'reconciliationReason',trim(p_reason),
        'previousInvoiceId',unit.purchase_invoice_id,'previousUnitCost',unit.unit_cost,'previousQuantity',unit.current_quantity)
      where id=unit.id returning * into unit;
    result := result || jsonb_build_array(to_jsonb(unit));
  end loop;
  insert into public.inventory_operations(id,request,result,performed_by) values(p_request_id,request_data,result,p_actor);
  return result;
end;
$$;
revoke all on function public.reconcile_duplicate_suit_rolls(uuid,jsonb,uuid,numeric,numeric,text,text,text) from public,anon,authenticated;
grant execute on function public.reconcile_duplicate_suit_rolls(uuid,jsonb,uuid,numeric,numeric,text,text,text) to service_role;
commit;