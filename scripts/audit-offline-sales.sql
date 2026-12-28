-- Read-only: do not infer a second stock deduction from a missing item name.
begin read only;

with lines as (
  select o.id, o.data->>'orderNumber' bill_number, o.data->>'storeId' store_id,
    line, ordinal
  from public.offline_orders o
  cross join lateral jsonb_array_elements(coalesce(o.data->'items','[]')) with ordinality items(line,ordinal)
  where o.data->>'orderType' in ('readymade','combined')
    and o.data->>'status'<>'Cancelled'
), movements as (
  select l.id,l.bill_number,l.store_id,l.ordinal,l.line,
    coalesce(sum(-e.quantity_delta),0) recorded_deduction,
    array_agg(distinct u.item_name) filter(where nullif(trim(u.item_name),'') is not null) linked_names,
    count(distinct u.barcode) matched_barcodes
  from lines l
  left join lateral jsonb_array_elements_text(coalesce(l.line->'barcodes','[]')) b(barcode) on true
  left join public.inventory_units u on u.barcode=b.barcode
  left join public.inventory_events e on e.inventory_unit_id=u.id
    and e.reference_type='offline_bill' and e.reference_id=l.id
    and e.event_type in ('sold','quantity_adjustment') and e.quantity_delta<0
  group by l.id,l.bill_number,l.store_id,l.ordinal,l.line
)
select id,bill_number,store_id,ordinal,line->>'itemName' saved_name,linked_names,
  line->>'productId' product_id,line->'barcodes' barcodes,
  (line->>'qty')::numeric billed_quantity,recorded_deduction,matched_barcodes,
  case when recorded_deduction=(line->>'qty')::numeric then 'deduction recorded - do not deduct again'
    else 'movement mismatch - manual reconciliation required' end stock_review
from movements
where nullif(trim(line->>'itemName'),'') is null or line->>'itemName' in ('null','undefined')
  or recorded_deduction<>(line->>'qty')::numeric
order by bill_number,ordinal;

select id,store_id,data->>'name' item_name,data->>'quantity' stored_total,
  (select sum(value::numeric) from jsonb_each_text(coalesce(data->'stockBreakdown',data->'sizeBreakdown'))) size_total
from public.fc_fabrics
where lower(coalesce(data->>'itemType','other'))<>'fabric'
  and jsonb_typeof(coalesce(data->'stockBreakdown',data->'sizeBreakdown'))='object'
  and coalesce(data->'stockBreakdown',data->'sizeBreakdown')<>'{}'::jsonb
  and (data->>'quantity')::numeric is distinct from
    (select sum(value::numeric) from jsonb_each_text(coalesce(data->'stockBreakdown',data->'sizeBreakdown')));

rollback;
