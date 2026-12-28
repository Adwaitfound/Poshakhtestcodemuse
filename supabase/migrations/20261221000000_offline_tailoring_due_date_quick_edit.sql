begin;
set local lock_timeout = '5s';

do $migration$
declare
  original text;
  definition text;
begin
  select pg_get_functiondef('public.manage_offline_tailoring_job_before_quality_evidence(jsonb,text,text)'::regprocedure)
    into original;
  definition := replace(original,
    $old$if action_name not in ('assign','send','receive','qc','ready','deliver','rework')$old$,
    $new$if action_name not in ('assign','send','receive','qc','ready','deliver','rework','reschedule_due_date')$new$);
  if definition = original then raise exception 'Tailoring action validation does not match expected source'; end if;

  original := definition;
  definition := replace(definition,
    $old$when 'ready' then 'Ready' when 'deliver' then 'Delivered' when 'rework' then 'Rework' end;$old$,
    $new$when 'ready' then 'Ready' when 'deliver' then 'Delivered' when 'rework' then 'Rework'
    when 'reschedule_due_date' then stage end;$new$);
  if definition = original then raise exception 'Tailoring stage mapping does not match expected source'; end if;

  original := definition;
  definition := replace(definition,
    $old$  old_status := job->>'status';$old$,
    $new$  if action_name='reschedule_due_date' then
    if stage='Delivered' then raise exception 'Delivered garments cannot be rescheduled'; end if;
    if coalesce(p_request->>'dueDate','') !~ '^\d{4}-\d{2}-\d{2}$' then
      raise exception 'Enter a valid delivery date';
    end if;
    begin
      if to_char((p_request->>'dueDate')::date,'YYYY-MM-DD') is distinct from p_request->>'dueDate' then
        raise exception 'Enter a valid delivery date';
      end if;
    exception when others then
      raise exception 'Enter a valid delivery date';
    end;
  end if;
  old_status := job->>'status';$new$);
  if definition = original then raise exception 'Tailoring date validation does not match expected source'; end if;

  original := definition;
  definition := replace(definition,
    $old$    'photos',photos,'reason',reason,'requestId',request_id);$old$,
    $new$    'photos',photos,'reason',reason,'requestId',request_id,
    'previousDueDate',job->>'dueDate',
    'dueDate',case when action_name='reschedule_due_date' then p_request->>'dueDate' else job->>'dueDate' end);$new$);
  if definition = original then raise exception 'Tailoring history entry does not match expected source'; end if;

  original := definition;
  definition := replace(definition,
    $old$    'status',next_status);$old$,
    $new$    'dueDate',case when action_name='reschedule_due_date' then p_request->>'dueDate' else job->>'dueDate' end,
    'status',next_status);$new$);
  if definition = original then raise exception 'Tailoring job update does not match expected source'; end if;

  original := definition;
  definition := replace(definition,
    $old$  result := result || jsonb_build_object('updatedAt',clock_timestamp(),'checkoutRevision',coalesce((previous->>'checkoutRevision')::bigint,0)+1);$old$,
    $new$  result := result || jsonb_build_object(
    'dueDate',(select min(value->>'dueDate') from jsonb_array_elements(coalesce(result->'garments','[]'::jsonb)) value),
    'updatedAt',clock_timestamp(),'checkoutRevision',coalesce((previous->>'checkoutRevision')::bigint,0)+1);$new$);
  if definition = original then raise exception 'Tailoring order revision update does not match expected source'; end if;

  execute definition;
end;
$migration$;

notify pgrst, 'reload schema';
commit;
