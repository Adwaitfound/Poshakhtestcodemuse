begin;
set local lock_timeout='5s';

do $migration$
declare original text; definition text;
begin
  select pg_get_functiondef('public.manage_offline_tailoring_job_before_quality_evidence(jsonb,text,text)'::regprocedure) into original;
  definition := replace(original,
    'perform set_config(''poshakh.unified_order'',order_id,true);',
    'perform set_config(''poshakh.tailoring_stage_write'',order_id,true); perform set_config(''poshakh.unified_order'',order_id,true);');
  definition := replace(definition,
    'perform set_config(''poshakh.unified_order'','''',true);',
    'perform set_config(''poshakh.tailoring_stage_write'','''',true); perform set_config(''poshakh.unified_order'','''',true);');
  if definition=original then raise exception 'Tailoring stage writer does not match expected source'; end if;
  execute definition;
end;
$migration$;

create function public.guard_offline_tailoring_stage_writes() returns trigger
language plpgsql set search_path=public as $$
declare job jsonb; replacement jsonb; protected boolean := false;
begin
  if current_setting('poshakh.tailoring_stage_write',true)=old.id then return new; end if;
  for job in select value from jsonb_array_elements(case when jsonb_typeof(old.data->'garments')='array'
    then old.data->'garments' else '[]'::jsonb end) loop
    if nullif(job->>'tailoringStage','') is null then continue; end if;
    protected := true;
    select value into replacement from jsonb_array_elements(case when jsonb_typeof(new.data->'garments')='array'
      then new.data->'garments' else '[]'::jsonb end) where value->>'id'=job->>'id';
    if replacement is null or jsonb_build_array(job->'tailoringStage',job->'tailoringHistory',job->'status',
        job->'tailorName',job->'tailorId',job->'sentToTailor') is distinct from
      jsonb_build_array(replacement->'tailoringStage',replacement->'tailoringHistory',replacement->'status',
        replacement->'tailorName',replacement->'tailorId',replacement->'sentToTailor') then
      raise exception 'Use tailoring stage actions; generic updates cannot remove or overwrite job progress';
    end if;
  end loop;
  if protected and new.data->'status' is distinct from old.data->'status'
    and new.data->>'status'<>'Cancelled' then
    raise exception 'Order status cannot change independently of tailoring job progress';
  end if;
  return new;
end;
$$;
create trigger offline_tailoring_stage_write_guard before update of data on public.offline_orders
for each row execute function public.guard_offline_tailoring_stage_writes();
revoke all on function public.guard_offline_tailoring_stage_writes() from public,anon,authenticated;
commit;
