begin;
set local lock_timeout='5s';

do $patch$
declare
  definition text;
  original_gate text := 'p_role = ''fc'' and selection ? ''managerApproval''';
  employee_gate text := 'p_role in (''fc'',''staff'',''employee'') and selection ? ''managerApproval''';
begin
  if to_regprocedure('public.offline_discount_quote_role_base(jsonb,jsonb,text)') is null then
    raise exception 'Existing validated discount policy is required';
  end if;
  definition := pg_get_functiondef('public.offline_discount_quote(jsonb,jsonb,text)'::regprocedure);
  if position('manual_amount>2000ormanual_amount>round(remaining*0.25,2)'
    in regexp_replace(definition,'[[:space:]]','','g')) = 0 then
    raise exception 'Unexpected discount limits; no policy was changed';
  end if;
  if position(original_gate in definition) > 0 then
    if length(definition) - length(replace(definition,original_gate,'')) <> length(original_gate) then
      raise exception 'Ambiguous discount authorization; no policy was changed';
    end if;
    definition := replace(definition,original_gate,employee_gate);
    execute replace(definition,'Manager discounts are limited','Employee/manager discounts are limited');
  elsif position(employee_gate in definition) = 0 then
    raise exception 'Unexpected discount authorization; no policy was changed';
  end if;
end;
$patch$;

revoke all on function public.offline_discount_quote(jsonb,jsonb,text) from public,anon,authenticated;
grant execute on function public.offline_discount_quote(jsonb,jsonb,text) to service_role;
notify pgrst,'reload schema';
commit;
