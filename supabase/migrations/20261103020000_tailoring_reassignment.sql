begin;
set local lock_timeout = '5s';
do $migration$
declare definition text; original text;
begin
  select pg_get_functiondef('public.manage_offline_tailoring_job_before_quality_evidence(jsonb,text,text)'::regprocedure) into original;
  definition := replace(original,
    'if action_name=''assign'' and (stage<>''Taken'' or tailor is null or length(tailor)>120)',
    'if action_name=''assign'' and (stage not in (''Taken'',''Assigned'',''Rework'') or tailor is null or length(tailor)>120)');
  definition := replace(definition, 'when ''assign'' then ''Assigned'' when ''send''',
    'when ''assign'' then case when stage=''Rework'' then ''Rework'' else ''Assigned'' end when ''send''');
  if definition=original then raise exception 'Tailoring reassignment source does not match expected function'; end if;
  execute definition;
end;
$migration$;
commit;
