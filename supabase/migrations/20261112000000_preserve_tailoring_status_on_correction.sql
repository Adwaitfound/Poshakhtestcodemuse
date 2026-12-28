begin;
set local lock_timeout='5s';

do $migration$
declare original text; definition text;
begin
  select pg_get_functiondef('public.edit_unified_offline_order_before_business_dates(jsonb,text,text)'::regprocedure) into original;
  definition := replace(original,
    $old$bill := bill || jsonb_build_object('status',case
    when not exists(select 1 from jsonb_array_elements(bill->'fulfillment')$old$,
    $new$bill := bill || jsonb_build_object('status',case
    when exists(select 1 from jsonb_array_elements(previous->'garments') j where nullif(j->>'tailoringStage','') is not null)
      and jsonb_array_length(previous->'garments')=jsonb_array_length(garments)
      and not exists(select 1 from jsonb_array_elements(previous->'garments') j
        where not exists(select 1 from jsonb_array_elements(garments) n where n->>'id'=j->>'id'))
      and (previous->>'status' is distinct from 'Delivered' or total=paid)
      then previous->>'status'
    when not exists(select 1 from jsonb_array_elements(bill->'fulfillment')$new$);
  if definition=original then raise exception 'Order correction status logic does not match expected source'; end if;
  execute definition;
end;
$migration$;

notify pgrst,'reload schema';
commit;
