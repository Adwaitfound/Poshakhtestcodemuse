begin;
set local lock_timeout='5s';

do $migration$
declare original text; definition text;
begin
  original := pg_get_functiondef('public.edit_unified_offline_order_before_business_dates(jsonb,text,text)'::regprocedure);
  definition := replace(original,
    $old$    when exists(select 1 from jsonb_array_elements(previous->'garments') j where nullif(j->>'tailoringStage','') is not null)$old$,
    $new$    when exists(select 1 from jsonb_array_elements(previous->'garments') j where nullif(j->>'tailoringStage','') is not null)
      and jsonb_array_length(garments)>jsonb_array_length(previous->'garments')
      and not exists(select 1 from jsonb_array_elements(previous->'garments') j
        where not exists(select 1 from jsonb_array_elements(garments) n where n->>'id'=j->>'id'))
      then case when exists(select 1 from jsonb_array_elements(garments) g
        where coalesce(g->>'status','Pending')<>'Pending'
          or coalesce(nullif(g->>'tailoringStage',''),'Taken')<>'Taken')
        then 'In Progress' else 'Taken' end
    when exists(select 1 from jsonb_array_elements(previous->'garments') j where nullif(j->>'tailoringStage','') is not null)$new$);
  if definition=original then raise exception 'Correction status logic does not match expected source'; end if;
  original := definition;
  definition := replace(definition,
    $old$  perform set_config('poshakh.unified_order',order_id,true);
  update public.offline_orders set data=bill where id=order_id;$old$,
    $new$  perform set_config('poshakh.tailoring_correction',order_id,true);
  perform set_config('poshakh.unified_order',order_id,true);
  update public.offline_orders set data=bill where id=order_id;
  perform set_config('poshakh.tailoring_correction','',true);$new$);
  if definition=original then raise exception 'Correction writer does not match expected source'; end if;
  execute definition;

  original := pg_get_functiondef('public.guard_offline_tailoring_stage_writes()'::regprocedure);
  definition := replace(original,
    $old$    and not (
      coalesce(current_setting('poshakh.legacy_stock_delivery',true)=old.id,false)$old$,
    $new$    and not (
      coalesce(current_setting('poshakh.tailoring_correction',true)=old.id,false)
      and jsonb_array_length(new.data->'garments')>jsonb_array_length(old.data->'garments')
      and not exists(select 1 from jsonb_array_elements(old.data->'garments') j
        where not exists(select 1 from jsonb_array_elements(new.data->'garments') n where n->>'id'=j->>'id'))
      and not exists(select 1 from jsonb_array_elements(new.data->'garments') n
        where not exists(select 1 from jsonb_array_elements(old.data->'garments') j where j->>'id'=n->>'id')
          and (n->>'status' is distinct from 'Pending' or nullif(n->>'tailoringStage','') is not null))
      and new.data->>'status'=case when exists(select 1 from jsonb_array_elements(new.data->'garments') g
        where coalesce(g->>'status','Pending')<>'Pending'
          or coalesce(nullif(g->>'tailoringStage',''),'Taken')<>'Taken')
        then 'In Progress' else 'Taken' end
    )
    and not (
      coalesce(current_setting('poshakh.legacy_stock_delivery',true)=old.id,false)$new$);
  if definition=original then raise exception 'Tailoring status guard does not match expected source'; end if;
  execute definition;
end;
$migration$;

notify pgrst,'reload schema';
commit;
