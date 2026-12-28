begin;
set local lock_timeout = '5s';

create or replace function public.transferred_fabric_details(p_data jsonb)
returns jsonb language plpgsql stable security definer set search_path=public as $$
declare
  source jsonb;
  details jsonb := coalesce(p_data,'{}'::jsonb);
  field text;
begin
  select jsonb_build_object('name',f.name,'itemType','Fabric','sku',f.sku,'unit',f.unit,
    'costPerMeter',f."costPerMeter",'sellingPrice',f."sellingPrice",'vendorName',f."vendorName")
    into source from public.fabrics f
    where f.id::text=details->>'sourceFabricId' and lower(f.type)='fabric';
  if not found then return details; end if;
  foreach field in array array['name','itemType','sku','unit','costPerMeter','sellingPrice','vendorName'] loop
    if nullif(btrim(details->>field),'') is null and nullif(btrim(source->>field),'') is not null then
      details := jsonb_set(details,array[field],source->field,true);
    end if;
  end loop;
  return details;
end;
$$;
revoke all on function public.transferred_fabric_details(jsonb) from public,anon,authenticated;
grant execute on function public.transferred_fabric_details(jsonb) to service_role;

create or replace function public.inherit_transferred_fabric_details()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  new.data := public.transferred_fabric_details(new.data);
  return new;
end;
$$;
revoke all on function public.inherit_transferred_fabric_details() from public,anon,authenticated;

drop trigger if exists fc_transferred_fabric_details on public.fc_fabrics;
create trigger fc_transferred_fabric_details before insert or update of data,store_id on public.fc_fabrics
  for each row when (new.store_id in ('fc','br'))
  execute function public.inherit_transferred_fabric_details();

update public.fc_fabrics
  set data=public.transferred_fabric_details(data)
  where store_id in ('fc','br') and data is distinct from public.transferred_fabric_details(data);

notify pgrst,'reload schema';
commit;
