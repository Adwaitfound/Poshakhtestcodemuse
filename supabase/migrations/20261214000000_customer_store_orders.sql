begin;
set local lock_timeout = '5s';

-- In-store bills for a Customer App login, matched by phone on the customer record or the bill.
-- Returns customer-facing fields only (no photos, measurements, costs or staff notes).
create or replace function public.customer_store_orders(p_phone text)
returns jsonb language sql stable security definer set search_path=public as $$
  with target as (select public.offline_customer_phone(p_phone) phone),
  customers as (
    select c.id from public.offline_customers c, target t
    where length(t.phone) >= 10 and public.offline_customer_phone(coalesce(nullif(c.phone,''), c.data->>'phone', c.data->>'customerPhone')) = t.phone
  ),
  bills as (
    select o.data from public.offline_orders o, target t
    where length(t.phone) >= 10 and coalesce(o.data->>'source','') <> 'customer-app'
      and (o.data->>'customerId' in (select id from customers)
        or public.offline_customer_phone(coalesce(nullif(o.data->>'phone',''), o.data->>'customerPhone')) = t.phone)
    order by coalesce(o.data->>'orderDate', o.data->>'createdAt') desc
    limit 60
  )
  select coalesce(jsonb_agg(jsonb_build_object(
    'number', data->>'orderNumber',
    'date', coalesce(data->>'orderDate', left(data->>'createdAt',10)),
    'kind', case when data->>'billKind'='product' then 'product' when jsonb_array_length(case when jsonb_typeof(data->'garments')='array' then data->'garments' else '[]' end) > 0 then 'tailoring' else 'product' end,
    'status', data->>'status',
    'store', case when coalesce(data->>'storeId', case when data->>'orderNumber' like 'BR-%' then 'br' else 'fc' end) = 'br' then 'Poshakh Pune, Baner' else 'Poshakh Pune, FC Road' end,
    'total', coalesce((data->>'totalBill')::numeric, (data->>'totalAmount')::numeric, 0),
    'paid', coalesce((data->>'advancePaid')::numeric, (data->>'paidAmount')::numeric, 0),
    'balance', greatest(0, coalesce((data->>'balanceDue')::numeric, (data->>'balanceAmount')::numeric, 0)),
    'refunded', coalesce((data->>'refundedAmount')::numeric, 0),
    'dueDate', data->>'dueDate',
    'trialDate', data->>'trialDate',
    'items', (select coalesce(jsonb_agg(jsonb_build_object('name', i->>'itemName', 'qty', i->'qty', 'size', nullif(nullif(i->>'size',''),'quantity'),
        'unit', case when i->>'unitType'='fabric_roll' then 'm' else 'pcs' end,
        'image', case when i->>'imageUrl' like 'https://%' then i->>'imageUrl' end)), '[]'::jsonb)
      from jsonb_array_elements(case when jsonb_typeof(data->'items')='array' then data->'items' else '[]' end) i),
    'garments', (select coalesce(jsonb_agg(jsonb_build_object('type', coalesce(g->>'type','Garment'), 'qty', coalesce(g->'quantity','1'::jsonb),
        'fabric', g->>'fabricName', 'status', coalesce(g->>'status', data->>'status'), 'dueDate', coalesce(g->>'dueDate', data->>'dueDate'))), '[]'::jsonb)
      from jsonb_array_elements(case when jsonb_typeof(data->'garments')='array' then data->'garments' else '[]' end) g)
  )), '[]'::jsonb) from bills;
$$;
revoke all on function public.customer_store_orders(text) from public,anon,authenticated;
grant execute on function public.customer_store_orders(text) to service_role;

notify pgrst,'reload schema';
commit;
