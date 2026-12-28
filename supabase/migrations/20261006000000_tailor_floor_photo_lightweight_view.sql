create or replace view public.tailor_floor_documents_list as
select
  collection_name,
  document_id,
  case
    when collection_name = 'ledger' then data - 'imageUrls' - 'imageUrl'
    else data
  end as data
from public.tailor_floor_documents;

revoke all on public.tailor_floor_documents_list from anon, authenticated;
grant select on public.tailor_floor_documents_list to service_role;

notify pgrst, 'reload schema';
