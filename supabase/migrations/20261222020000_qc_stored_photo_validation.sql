begin;
set local lock_timeout = '5s';

create or replace function public.valid_offline_order_media_reference(p_photo jsonb,p_order_id text)
returns boolean language plpgsql stable set search_path=public as $$
declare photo_url text := p_photo#>>'{}';
begin
  if jsonb_typeof(p_photo) is distinct from 'string' or photo_url !~*
    '^/api/fc/order-media/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' then
    return false;
  end if;
  return exists(select 1 from public.offline_order_media_assets
    where id=split_part(photo_url,'/',5)::uuid and order_id=p_order_id);
end;
$$;
revoke all on function public.valid_offline_order_media_reference(jsonb,text) from public,anon,authenticated,service_role;

-- Update only the photo predicate; retain stage, payment, revision and retry checks.
do $migration$
declare target record; original text; old_predicate text; new_predicate text;
begin
  for target in select * from (values
    ('public.manage_offline_tailoring_job_before_quality_evidence(jsonb,text,text)'::regprocedure,'entry'),
    ('public.fulfill_unified_offline_order_before_legacy_stock_delivery(jsonb,text,text)'::regprocedure,'photo')
  ) as validators(signature,photo_variable) loop
    select pg_get_functiondef(target.signature) into original;
    old_predicate := format($old$(%s#>>'{}') !~ '^data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$'$old$,target.photo_variable);
    new_predicate := format('not public.valid_offline_order_media_reference(%s,order_id)',target.photo_variable);
    if strpos(original,old_predicate)>0 then
      execute replace(original,old_predicate,new_predicate);
    elsif strpos(original,new_predicate)=0 then
      raise exception 'QC photo validator does not match expected source: %',target.signature;
    end if;
  end loop;
end;
$migration$;

notify pgrst,'reload schema';
commit;
