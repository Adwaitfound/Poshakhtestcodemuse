begin;
set local lock_timeout = '5s';

-- Customer app order IDs: PoshakhAPP1001 for product orders, PoshakhAPPCSM1001 for custom (tailoring) orders and quote requests.
create sequence if not exists public.customer_app_product_order_seq start with 1001 minvalue 1001;
create sequence if not exists public.customer_app_custom_order_seq start with 1001 minvalue 1001;
revoke all on sequence public.customer_app_product_order_seq, public.customer_app_custom_order_seq from public, anon, authenticated;

create or replace function public.next_customer_app_order_ref(p_custom boolean)
returns text language sql security definer set search_path = public as $$
  select case when p_custom then 'PoshakhAPPCSM' || nextval('public.customer_app_custom_order_seq')
    else 'PoshakhAPP' || nextval('public.customer_app_product_order_seq') end;
$$;
revoke all on function public.next_customer_app_order_ref(boolean) from public, anon, authenticated;
grant execute on function public.next_customer_app_order_ref(boolean) to service_role;

commit;
