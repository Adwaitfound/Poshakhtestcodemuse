alter table public.tailor_floor_documents
  add column if not exists list_data jsonb;

create or replace function public.tailor_floor_cache_list_data()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  new.list_data := case
    when new.collection_name = 'ledger' then new.data - array['imageUrls', 'imageUrl']
    else null
  end;
  return new;
end;
$$;

revoke all on function public.tailor_floor_cache_list_data() from public, anon, authenticated;
grant execute on function public.tailor_floor_cache_list_data() to service_role;

drop trigger if exists tailor_floor_cache_list_data on public.tailor_floor_documents;
create trigger tailor_floor_cache_list_data
before insert or update of data, collection_name on public.tailor_floor_documents
for each row execute function public.tailor_floor_cache_list_data();

update public.tailor_floor_documents
set list_data = data - array['imageUrls', 'imageUrl']
where collection_name = 'ledger' and list_data is null;

create or replace view public.tailor_floor_documents_list as
select
  collection_name,
  document_id,
  case when collection_name = 'ledger' then list_data else data end as data
from public.tailor_floor_documents;

revoke all on public.tailor_floor_documents_list from anon, authenticated;
grant select on public.tailor_floor_documents_list to service_role;

notify pgrst, 'reload schema';