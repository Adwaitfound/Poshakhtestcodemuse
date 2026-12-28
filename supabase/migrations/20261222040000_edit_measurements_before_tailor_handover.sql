-- Older orders were moved to "In progress" when a tailor was assigned, which locked their
-- measurements before the garment was handed over. Allow measurement edits until it is sent.
begin;
do $patch$
declare
  definition text;
  updated text;
  not_sent constant text := $cond$(job->>'status'='In progress' and job->>'tailoringStage' in ('Taken','Assigned') and coalesce(job->'sentToTailor','null'::jsonb) in ('null'::jsonb,'false'::jsonb))$cond$;
begin
  definition := pg_get_functiondef('public.update_unified_offline_order_before_business_dates(jsonb,text,text)'::regprocedure);
  updated := replace(definition, $old$if job->>'status' is distinct from 'Pending' then$old$,
    $new$if job->>'status' is distinct from 'Pending' and not $new$ || not_sent || $new$ then$new$);
  if updated=definition then raise exception 'Unexpected job measurement lock'; end if;
  definition := updated;
  updated := replace(definition, $old$if job->>'status'<>'Pending' and updated_job->'measurementsConfirmed'$old$,
    $new$if job->>'status'<>'Pending' and not $new$ || not_sent || $new$ and updated_job->'measurementsConfirmed'$new$);
  if updated=definition then raise exception 'Unexpected measurement confirmation lock'; end if;
  execute updated;
end;
$patch$;
commit;
