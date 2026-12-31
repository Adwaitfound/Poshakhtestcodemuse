-- READ-ONLY diagnosis for Sayali BR bill Rs15,050 (2026-12-31).
-- Compares saved stock vs physical identities exactly like
-- unified_checkout_labels: inventory_units at location 'br', status not in
-- sold/lost/finished, current_quantity > 0, product_id = branch id or
-- sourceFabricId alias. No writes.
with wanted(name, requested) as (values
  ('Zari Kota With Cross Stich - Pink', 1),
  ('Block print fabric - 2', 2.5),
  ('Block print with mirror - 1', 2.5),
  ('Block print with mirror - 3', 2.5),
  ('Maheshwari KurtaWarli Dupatta Set', 1),
  ('Blockprint white Peach kurta', 2.5),
  ('Dabu Blue Big Elephant', 2.5),
  ('Block print fabric - 4', 2.5)
), branch as (
  select w.name as wanted_name, w.requested, b.id, b.store_id,
         b.data->>'name' as stock_name, b.data->>'itemType' as item_type,
         nullif(b.data->>'sourceFabricId','') as alias_id,
         nullif(b.data->>'stockMeters','')::numeric as stock_meters,
         nullif(b.data->>'quantity','')::numeric as quantity,
         coalesce(b.data->'stockBreakdown', b.data->'sizeBreakdown') as breakdown,
         b.data->>'sellingPrice' as selling_price
  from wanted w
  left join public.fc_fabrics b
    on b.store_id = 'br' and lower(b.data->>'name') = lower(w.name)
)
select wanted_name, requested, id as branch_id, alias_id, item_type, selling_price,
       stock_meters, quantity, breakdown,
       coalesce(stock_meters, quantity,
         (select sum(value::numeric) from jsonb_each_text(coalesce(breakdown,'{}'::jsonb)))) as saved_stock,
       (select coalesce(sum(u.current_quantity),0) from public.inventory_units u
         where u.product_id in (branch.id::text, branch.alias_id)
           and u.location_type = 'br'
           and u.status not in ('sold','lost','finished')
           and u.current_quantity > 0) as physical_identities,
       (select string_agg(u.barcode || ':' || u.current_quantity || ':' || u.status, ', ' order by u.barcode)
          from public.inventory_units u
         where u.product_id in (branch.id::text, branch.alias_id)
           and u.location_type = 'br'
           and u.status not in ('sold','lost','finished')
           and u.current_quantity > 0) as identity_barcodes
from branch
order by wanted_name;
