begin;

-- Archive in place: keep historical balances, bills, labels and audit references.
create or replace function public.reject_retired_franchise_write()
returns trigger language plpgsql set search_path = public, pg_temp as $$
begin
  raise exception 'Franchise functionality is retired. Historical records are read-only.';
end $$;
revoke all on function public.reject_retired_franchise_write() from public, anon, authenticated;

do $$
declare table_name text;
begin
  foreach table_name in array array[
    'franchises', 'franchise_stock', 'franchise_orders', 'franchise_customers',
    'franchise_catalog', 'franchise_variation_fabrics', 'franchise_variation_designs',
    'franchise_bill_counters', 'custom_stitching_requests', 'stock_transfers', 'stock_requests'
  ] loop
    if to_regclass('public.' || table_name) is not null then
      execute format('revoke all on table public.%I from anon, authenticated', table_name);
      execute format('drop trigger if exists retired_franchise_read_only on public.%I', table_name);
      execute format('create trigger retired_franchise_read_only before insert or update or delete on public.%I for each row execute function public.reject_retired_franchise_write()', table_name);
      execute format('drop trigger if exists retired_franchise_no_truncate on public.%I', table_name);
      execute format('create trigger retired_franchise_no_truncate before truncate on public.%I for each statement execute function public.reject_retired_franchise_write()', table_name);
    end if;
  end loop;
end $$;

create or replace function public.protect_archived_franchise_rows()
returns trigger language plpgsql set search_path = public, pg_temp as $$
declare old_row jsonb; new_row jsonb;
begin
  if tg_op <> 'INSERT' then old_row := to_jsonb(old); end if;
  if tg_op <> 'DELETE' then new_row := to_jsonb(new); end if;
  if tg_table_name = 'inventory_units' then
    if old_row->>'location_type' = 'franchise' or new_row->>'location_type' = 'franchise' then
      raise exception 'Franchise stock is archived and cannot be changed.';
    end if;
  elsif nullif(old_row->>'franchise_id','') is not null or nullif(new_row->>'franchise_id','') is not null then
    raise exception 'Franchise functionality is retired. Historical records are read-only.';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end $$;
revoke all on function public.protect_archived_franchise_rows() from public, anon, authenticated;

drop trigger if exists protect_archived_franchise on public.inventory_units;
create trigger protect_archived_franchise before insert or update or delete on public.inventory_units
for each row execute function public.protect_archived_franchise_rows();

do $$
declare table_name text;
begin
  foreach table_name in array array['expenses', 'variation_orders'] loop
    if to_regclass('public.' || table_name) is not null then
      execute format('drop trigger if exists protect_archived_franchise on public.%I', table_name);
      execute format('create trigger protect_archived_franchise before insert or update or delete on public.%I for each row execute function public.protect_archived_franchise_rows()', table_name);
    end if;
  end loop;
end $$;

revoke all on function public.universal_franchise_bill(uuid,text,jsonb,jsonb,numeric,text,text)
from public, anon, authenticated, service_role;

commit;
