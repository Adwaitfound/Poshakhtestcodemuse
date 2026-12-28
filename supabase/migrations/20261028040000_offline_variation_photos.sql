begin;
set local lock_timeout = '5s';

create or replace function public.save_offline_product_group_photos(
  p_id uuid,p_store text,p_name text,p_price numeric,p_notes text,p_image text,
  p_members jsonb,p_expected_version integer,p_actor text,p_role text,p_item_type text
) returns jsonb language plpgsql security definer set search_path=public as $$
declare
  member jsonb;
  result jsonb;
begin
  if p_role is null or p_role not in ('admin','owner') then raise exception 'Administrator access required'; end if;
  if jsonb_typeof(p_members) is distinct from 'array' then raise exception 'Provide a variation list'; end if;
  for member in select value from jsonb_array_elements(p_members) loop
    if member ? 'imageUrl' and (
      jsonb_typeof(member->'imageUrl') is distinct from 'string'
      or length(member->>'imageUrl')>2000000
      or ((member->>'imageUrl')<>'' and (member->>'imageUrl') !~ '^data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$')
    ) then raise exception 'Use a compressed JPEG, PNG or WebP variation photo (maximum 2 MB)'; end if;
  end loop;
  result := public.save_offline_product_group(p_id,p_store,p_name,p_price,p_notes,p_image,
    p_members,p_expected_version,p_actor,p_role,p_item_type);
  for member in select value from jsonb_array_elements(p_members) loop
    if member ? 'imageUrl' then
      update public.fc_fabrics set data=case when member->>'imageUrl'=''
        then data-'imageUrl' else data || jsonb_build_object('imageUrl',member->>'imageUrl') end
        where id::text=member->>'id' and store_id=p_store and data->>'stockGroupId'=p_id::text;
      if not found then raise exception 'Variation changed before its photo was saved; refresh and try again'; end if;
    end if;
  end loop;
  return result;
end;
$$;
revoke all on function public.save_offline_product_group_photos(uuid,text,text,numeric,text,text,jsonb,integer,text,text,text) from public,anon,authenticated;
grant execute on function public.save_offline_product_group_photos(uuid,text,text,numeric,text,text,jsonb,integer,text,text,text) to service_role;
commit;
