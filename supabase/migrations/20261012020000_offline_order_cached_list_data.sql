alter table public.offline_orders
  add column if not exists list_data jsonb;

create or replace function public.offline_order_cache_list_data()
returns trigger language plpgsql set search_path = public as $$
begin
  new.list_data := coalesce(new.data, '{}'::jsonb) - array['trialImages', 'qcImages', 'paymentProofs'];
  return new;
end;
$$;

revoke all on function public.offline_order_cache_list_data() from public, anon, authenticated;
drop trigger if exists offline_order_cache_list_data on public.offline_orders;
create trigger offline_order_cache_list_data
before insert or update of data on public.offline_orders
for each row execute function public.offline_order_cache_list_data();

update public.offline_orders
set list_data = coalesce(data, '{}'::jsonb) - array['trialImages', 'qcImages', 'paymentProofs']
where list_data is null;

create index if not exists offline_orders_created_at_desc_idx
  on public.offline_orders (created_at desc);

notify pgrst, 'reload schema';