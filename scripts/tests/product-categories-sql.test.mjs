import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { reset, sql, value } from './tailor-db.mjs'

const migration = readFileSync('supabase/migrations/20261102000000_shared_product_categories.sql', 'utf8')
const json = data => `'${JSON.stringify(data).replaceAll("'", "''")}'::jsonb`
const mensBranch = '00000000-0000-4000-8000-000000008101'
const customBranch = '00000000-0000-4000-8000-000000008102'
const intentionalBranch = '00000000-0000-4000-8000-000000008103'
const missingBranch = '00000000-0000-4000-8000-000000008104'
const compatibleShirtBranch = '00000000-0000-4000-8000-000000008108'

test('shared product types are protected and identity backfill changes category only', () => {
  reset()
  sql(`truncate offline_stock_group_history,offline_stock_groups;
    insert into product_types(name) values('Trousers') on conflict do nothing;
    insert into fabrics(id,name,type,"productCategory","stockBreakdown","currentLength","costPerMeter","sellingPrice")
      values ('source-shirt','Cotton shirt','shirt',null,'{"M":4}',10,50,1200),
      ('source-shirt-outfit','Cotton shirt compatibility','outfit','Shirt','{"M":1}',0,0,1200),
      ('source-mens','Cotton kurta','outfit','Men''s Kurta','{"M":3}',0,0,1800),
        ('source-custom','Formal trousers','outfit','Trousers','{"M":2}',0,0,1500),
        ('source-saree','Silk saree','saree',null,'{"Free":1}',0,0,2500),
        ('source-jewellery','Gold set','jewellery',null,'{"quantity":1}',0,0,5000);
    insert into fc_fabrics(id,store_id,data) values
      ('${mensBranch}','br',${json({ name: 'Existing kurta', itemType: 'Other', sourceFabricId: 'source-mens', quantity: 1, stockBreakdown: { M: 1 }, stockMeters: 0, sellingPrice: 1800, createdAt: '2026-01-02T03:04:05.000Z' })}),
      ('${customBranch}','fc',${json({ name: 'Formal trousers', itemType: 'Other', sourceFabricId: 'source-custom', quantity: 2, stockBreakdown: { M: 2 }, stockMeters: 0, sellingPrice: 1500 })}),
      ('${intentionalBranch}','br',${json({ name: 'Intentional kurta set', itemType: 'Kurta Set', sourceFabricId: 'source-shirt', quantity: 1, stockBreakdown: { M: 1 } })}),
      ('${missingBranch}','br',${json({ name: 'Missing category', sourceFabricId: 'source-shirt', quantity: 1, stockBreakdown: { M: 1 } })}),
      ('${compatibleShirtBranch}','fc',${json({ name: 'Legacy shirt', itemType: 'Other', sourceFabricId: 'source-shirt-outfit', quantity: 1, stockBreakdown: { M: 1 } })}),
      ('00000000-0000-4000-8000-000000008105','br',${json({ name: 'Unlinked Other', itemType: 'Other', quantity: 1 })}),
      ('00000000-0000-4000-8000-000000008106','br',${json({ name: 'Name must not be guessed as a shirt', itemType: 'Other', sourceFabricId: 'missing-source', quantity: 1 })});
    select create_inventory_unit('CATEGORY-BR-LABEL','outfit','Existing kurta','${mensBranch}',null,'M',null,1,'piece','br',null,null,'Tester');
    insert into offline_orders(id,data) values('category-preservation','{"totalBill":1800,"advancePaid":500,"balanceDue":1300,"createdAt":"2026-01-02T03:04:05.000Z"}');`)

  const before = sql(`select jsonb_build_object(
    'branchData', (select data-'itemType' from fc_fabrics where id='${mensBranch}'),
    'barcode', (select jsonb_build_object('quantity',current_quantity,'created',created_at) from inventory_units where barcode='CATEGORY-BR-LABEL'),
    'events', (select count(*) from inventory_events),
    'bill', (select data from offline_orders where id='category-preservation'),
    'created', (select created_at from fc_fabrics where id='${mensBranch}'),
    'stock', (select jsonb_build_object('quantity',data->'quantity','meters',data->'stockMeters','breakdown',data->'stockBreakdown','price',data->'sellingPrice') from fc_fabrics where id='${mensBranch}')
  )::text;`)
  sql(migration)

  assert.equal(sql(`select "productCategory" from fabrics where id='source-shirt';`), 'Shirt')
  assert.equal(sql(`select "productCategory" from fabrics where id='source-shirt-outfit';`), 'Shirt')
  assert.equal(sql(`select "productCategory" from fabrics where id='source-mens';`), "Men's Kurta")
  assert.equal(sql(`select "productCategory" from fabrics where id='fabric';`), 'Fabric')
  assert.equal(sql(`select "productCategory" from fabrics where id='outfit';`), 'Outfit')
  assert.equal(sql(`select "productCategory" from fabrics where id='source-saree';`), 'Saree')
  assert.equal(sql(`select "productCategory" from fabrics where id='source-jewellery';`), 'Accessories')
  assert.equal(sql(`select data->>'itemType' from fc_fabrics where id='${mensBranch}';`), "Men's Kurta")
  assert.equal(sql(`select data->>'itemType' from fc_fabrics where id='${customBranch}';`), 'Trousers')
  assert.equal(sql(`select data->>'itemType' from fc_fabrics where id='${intentionalBranch}';`), 'Kurta Set')
  assert.equal(sql(`select data->>'itemType' from fc_fabrics where id='${missingBranch}';`), 'Shirt')
  assert.equal(sql(`select data->>'itemType' from fc_fabrics where id='${compatibleShirtBranch}';`), 'Shirt')
  assert.equal(sql(`select data->>'itemType' from fc_fabrics where id='00000000-0000-4000-8000-000000008105';`), 'Other')
  assert.equal(sql(`select data->>'itemType' from fc_fabrics where id='00000000-0000-4000-8000-000000008106';`), 'Other')
  assert.equal(sql(`select type from fabrics where id='source-shirt';`), 'shirt')
  assert.equal(sql(`select type from fabrics where id='source-shirt-outfit';`), 'outfit')
  assert.equal(sql(`select count(*) from product_types where lower(name)='shirt';`), '1')
  assert.equal(sql(`select has_table_privilege('authenticated','product_types','select');`), 'f')
  assert.equal(sql(`select has_table_privilege('authenticated','product_types','insert');`), 'f')
  assert.equal(sql(`select has_table_privilege('service_role','product_types','insert');`), 't')
  assert.throws(() => sql(`insert into fc_fabrics(id,store_id,data) values('00000000-0000-4000-8000-000000008107','fc','{"name":"Invalid","itemType":"Not registered"}');`), /shared product type list/)
  assert.throws(() => sql(`insert into fabrics(id,name,type,"productCategory") values('invalid-online','Invalid','outfit','Not registered');`), /shared product type list/)

  sql(migration)
  const after = sql(`select jsonb_build_object(
    'branchData', (select data-'itemType' from fc_fabrics where id='${mensBranch}'),
    'barcode', (select jsonb_build_object('quantity',current_quantity,'created',created_at) from inventory_units where barcode='CATEGORY-BR-LABEL'),
    'events', (select count(*) from inventory_events),
    'bill', (select data from offline_orders where id='category-preservation'),
    'created', (select created_at from fc_fabrics where id='${mensBranch}'),
    'stock', (select jsonb_build_object('quantity',data->'quantity','meters',data->'stockMeters','breakdown',data->'stockBreakdown','price',data->'sellingPrice') from fc_fabrics where id='${mensBranch}')
  )::text;`)
  assert.equal(after, before)
})

test('colour group save APIs accept registry-backed categories and reject unregistered ones', () => {
  reset()
  sql(`truncate offline_stock_group_history,offline_stock_groups;`)
  const group = '00000000-0000-4000-8000-000000008201'
  const item = '00000000-0000-4000-8000-000000008202'
  sql(`insert into product_types(name) values('Trousers') on conflict do nothing;
    insert into fc_fabrics(id,store_id,data) values('${item}','br','${JSON.stringify({ name: 'Formal trousers', itemType: 'Trousers', quantity: 2, stockBreakdown: { M: 2 } }).replaceAll("'", "''")}');`)
  const members = JSON.stringify([{ id: item, colourName: 'Black' }]).replaceAll("'", "''")
  const save = `select save_offline_product_group('${group}','br','Formal trousers',1500,'','', '${members}'::jsonb,null,'Admin','admin','Trousers');`
  sql(save)
  assert.equal(sql(`select item_type from offline_stock_groups where id='${group}';`), 'Trousers')
  assert.equal(sql(`select data->>'itemType' from fc_fabrics where id='${item}';`), 'Trousers')
  assert.throws(() => sql(`select save_offline_product_group('00000000-0000-4000-8000-000000008203','br','Invalid',1500,'','', '${members}'::jsonb,null,'Admin','admin','Unregistered');`), /supported product category/)
  assert.equal(value(`count(*) from offline_stock_groups`), 1)
})

test('shared shirts, mens kurtas and custom products transfer to FC and BR without changing category, global totals or barcodes', () => {
  reset()
  for (const [index, category] of ['Shirt', "Men's Kurta", 'Trousers'].entries()) {
    const id = `transfer-category-${index}`
    const barcode = `CATEGORY-TRANSFER-${index}`
    sql(`insert into fabrics(id,name,type,"productCategory","stockBreakdown","sellingPrice")
      values('${id}','Shared category product','outfit',${json(category)}#>>'{}','{"M":2}',1500);
      select create_inventory_unit('${barcode}','outfit','Shared category product','${id}',null,'M',null,1,'piece','online',null,null,'Admin');`)
    for (const store of ['fc', 'br']) {
      const sendId = randomUUID()
      const receiveId = randomUUID()
      const send = `select universal_inventory_operation('${sendId}','send','["${barcode}"]','Admin','admin','${store}',null,'Category test');`
      const receive = `select universal_inventory_operation('${receiveId}','receive','["${barcode}"]','Admin','admin','${store}',null,'Category test');`
      sql(send); sql(send); sql(receive); sql(receive)
      assert.equal(sql(`select location_type from inventory_units where barcode='${barcode}';`), store)
      assert.equal(sql(`select "productCategory" from fabrics where id='${id}';`), category)
      assert.equal(sql(`select type from fabrics where id='${id}';`), 'outfit')
      assert.equal(value(`("stockBreakdown"->>'M')::numeric from fabrics where id='${id}'`), 2)
      assert.equal(value(`current_quantity from inventory_units where barcode='${barcode}'`), 1)
    }
  }
  assert.equal(value('count(*) from inventory_units'), 3)
  assert.equal(value('count(*) from offline_orders'), 0)
})

test('new identity-linked branch rows inherit categories while physical fabric and piece classifications stay separate', () => {
  reset()
  sql(`insert into fabrics(id,name,type,"productCategory") values('known-shirt','Known','outfit','Shirt');
    insert into fc_fabrics(id,store_id,data) values('00000000-0000-4000-8000-000000008501','br',
      '{"name":"Received","sourceFabricId":"known-shirt","itemType":"Other","quantity":0}');`)
  assert.equal(sql(`select data->>'itemType' from fc_fabrics where id='00000000-0000-4000-8000-000000008501';`), 'Shirt')
  assert.throws(() => sql(`update fabrics set "productCategory"='Shirt' where id='fabric';`), /physical fabric stock/)
  assert.throws(() => sql(`update fabrics set "productCategory"='Fabric' where id='known-shirt';`), /physical fabric stock/)
  assert.equal(sql(`select type from fabrics where id='known-shirt';`), 'outfit')
})

test('admin product type edits preserve sized stock, barcode identity and finance; reject stale, staff and metre/piece changes', () => {
  reset()
  const id = '00000000-0000-4000-8000-000000008601'
  sql(`insert into fc_fabrics(id,store_id,data) values('${id}','br',
    '{"name":"Local clothing","itemType":"Other","productCategory":"Other","quantity":3,"stockBreakdown":{"M":2,"38":1},"sizeBreakdown":{"M":2,"38":1},"sellingPrice":900,"costPrice":300,"notes":"Keep","invoiceId":"saved","imageUrl":"photo"}');
    select create_inventory_unit('EDIT-SIZE-38','outfit','Local clothing','${id}',null,'38',null,1,'piece','br',null,null,'Tester');`)
  const snapshot = () => sql(`select jsonb_build_object(
    'details',(select data-array['itemType','productCategory'] from fc_fabrics where id='${id}'),
    'units',(select jsonb_agg(to_jsonb(u) order by id) from inventory_units u),
    'events',(select jsonb_agg(to_jsonb(e) order by id) from inventory_events e),
    'sources',(select jsonb_agg(to_jsonb(f) order by id) from fabrics f),
    'bills',(select jsonb_agg(to_jsonb(o) order by id) from offline_orders o));`)
  const before = snapshot()
  const change = (category, expected = 'Other', role = 'admin', store = 'br') =>
    sql(`select set_offline_product_category('${id}','${store}',${json(category)}#>>'{}',${json(expected)}#>>'{}',null,'Admin','${role}');`)
  assert.throws(() => change('Kurti', 'Other', 'fc'), /Administrator/)
  assert.throws(() => change('Kurti', 'Other', 'admin', 'fc'), /not found/)
  assert.throws(() => change('Fabric'), /metres.*pieces/)
  assert.throws(() => change('Not registered'), /shared product type/)
  assert.equal(JSON.parse(change('Kurti')).item.itemType, 'Kurti')
  assert.equal(sql(`select data->>'productCategory' from fc_fabrics where id='${id}';`), 'Kurti')
  assert.equal(snapshot(), before)
  assert.throws(() => change('Dress'), /changed/)
  assert.equal(JSON.parse(change('Dress', 'Kurti')).item.itemType, 'Dress')
  assert.equal(snapshot(), before)
  assert.equal(sql(`select has_function_privilege('authenticated',
    'set_offline_product_category(uuid,text,text,text,integer,text,text)','execute');`), 'f')
})

test('changing a grouped product type updates all colours atomically without changing any stock, prices or labels', () => {
  reset()
  sql('truncate offline_stock_group_history,offline_stock_groups;')
  const group = '00000000-0000-4000-8000-000000008611'
  const red = '00000000-0000-4000-8000-000000008612'
  const blue = '00000000-0000-4000-8000-000000008613'
  sql(`insert into fc_fabrics(id,store_id,data) values
    ('${red}','br','{"name":"Red","itemType":"Outfit","quantity":2,"stockBreakdown":{"M":2},"sellingPrice":800}'),
    ('${blue}','br','{"name":"Blue","itemType":"Outfit","quantity":1,"stockBreakdown":{"L":1},"sellingPrice":900}');
    select save_offline_product_group('${group}','br','Summer',800,'','',
      ${json([{ id: red, colourName: 'Red' }, { id: blue, colourName: 'Blue', sellingPriceOverride: 900 }])},null,'Admin','admin','Outfit');`)
  const snapshot = () => sql(`select jsonb_agg(data-array['itemType','stockGroupVersion'] order by id) from fc_fabrics;`)
  const before = snapshot()
  const change = version => sql(`select set_offline_product_category('${red}','br','Top','Outfit',${version},'Admin','admin');`)
  assert.throws(() => change(2), /group changed/)
  const result = JSON.parse(change(1))
  assert.equal(result.affectedIds.length, 2)
  assert.equal(sql(`select item_type from offline_stock_groups where id='${group}';`), 'Top')
  assert.equal(value(`count(*) from fc_fabrics where data->>'itemType'='Top' and data->>'stockGroupVersion'='2'`), 2)
  assert.equal(snapshot(), before)
  assert.equal(value('count(*) from offline_stock_group_history'), 2)
})

test('removing a used type requires a replacement and merges Online, both stores and groups without inventory or history drift', () => {
  reset()
  sql('truncate offline_stock_group_history,offline_stock_groups;')
  const red = '00000000-0000-4000-8000-000000008701'
  const blue = '00000000-0000-4000-8000-000000008702'
  const fc = '00000000-0000-4000-8000-000000008703'
  const group = '00000000-0000-4000-8000-000000008704'
  sql(`insert into product_types(name) values('Shirt'),('Men''s Shirt') on conflict do nothing;
    insert into fabrics(id,name,type,"stockBreakdown","sellingPrice") values('merge-shirt','Legacy shirt','shirt','{"M":3}',1200);
    insert into fc_fabrics(id,store_id,data) values
      ('${red}','br','{"name":"Red","itemType":"Shirt","productCategory":"Shirt","quantity":2,"stockBreakdown":{"M":1,"38":1},"sellingPrice":1200,"imageUrl":"image"}'),
      ('${blue}','br','{"name":"Blue","itemType":"Shirt","quantity":1,"stockBreakdown":{"L":1},"sellingPrice":1300}'),
      ('${fc}','fc','{"name":"FC shirt","itemType":"Shirt","quantity":2,"sizeBreakdown":{"40":2},"sellingPrice":1250}');
    select save_offline_product_group('${group}','br','Shirts',1200,'','',
      ${json([{ id: red, colourName: 'Red' }, { id: blue, colourName: 'Blue' }])},null,'Admin','admin','Shirt');
    alter table fc_fabrics disable trigger fc_fabrics_sync_piece_quantity;
    update fc_fabrics set data=jsonb_set(data,'{quantity}','9') where id='${red}';
    alter table fc_fabrics enable trigger fc_fabrics_sync_piece_quantity;
    select create_inventory_unit('MERGE-TYPE-LABEL','outfit','Red shirt','${red}',null,'M',null,1,'piece','br',null,null,'Tester');
    insert into offline_orders(id,data) values('merge-type-history','{"items":[{"itemType":"Shirt","quantity":1}],"totalBill":1200,"advancePaid":500}');`)
  const snapshot = () => sql(`select jsonb_build_object(
    'online',(select jsonb_agg(to_jsonb(f)-'productCategory' order by id) from fabrics f),
    'branches',(select jsonb_agg((to_jsonb(b)-'data') || jsonb_build_object('data',data-array['itemType','productCategory','stockGroupVersion']) order by id) from fc_fabrics b),
    'units',(select jsonb_agg(to_jsonb(u) order by id) from inventory_units u),
    'events',(select jsonb_agg(to_jsonb(e) order by id) from inventory_events e),
    'bills',(select jsonb_agg(to_jsonb(o) order by id) from offline_orders o));`)
  const before = snapshot()
  const merge = replacement => sql(`select remove_product_type('Shirt',${replacement ? "'Men''s Shirt'" : 'null'},'Admin','admin');`)
  try {
    assert.throws(() => merge(false), /Choose a replacement/)
    assert.equal(snapshot(), before)
    const result = JSON.parse(merge(true))
    assert.deepEqual(result, { removed: 'Shirt', replacement: "Men's Shirt", online: 1, branches: 3, groups: 1 })
    assert.equal(value(`count(*) from product_types where name='Shirt'`), 0)
    assert.equal(sql(`select "productCategory" from fabrics where id='merge-shirt';`), "Men's Shirt")
    assert.equal(value(`count(*) from fc_fabrics where data->>'itemType'='Men''s Shirt'`), 3)
    assert.equal(sql(`select data->>'productCategory' from fc_fabrics where id='${red}';`), "Men's Shirt")
    assert.equal(sql(`select version from offline_stock_groups where id='${group}';`), '2')
    assert.equal(value(`count(*) from fc_fabrics where data->>'stockGroupVersion'='2'`), 2)
    assert.equal(snapshot(), before)
    assert.equal(value(`count(*) from offline_stock_group_history where snapshot->>'action'='merge_product_type'`), 1)
    sql(`update fc_fabrics set data=jsonb_set(data,'{stockBreakdown}','{"M":4}') where id='${red}';`)
    assert.equal(sql(`select data->>'quantity' from fc_fabrics where id='${red}';`), '4')
  } finally { sql(`insert into product_types(name) values('Shirt') on conflict do nothing;`) }
})

test('unused type deletion is private, protects core stock units and rejects invalid replacements', () => {
  reset()
  sql('truncate offline_stock_group_history,offline_stock_groups;')
  sql(`insert into product_types(name) values('Unused test type') on conflict do nothing;`)
  assert.throws(() => sql(`select remove_product_type('Unused test type',null,'Staff','fc');`), /Administrator/)
  assert.throws(() => sql(`select remove_product_type('Fabric','Shirt','Admin','admin');`), /Core stock/)
  assert.throws(() => sql(`select remove_product_type('Unused test type','Fabric','Admin','admin');`), /piece-based/)
  assert.throws(() => sql(`select remove_product_type('Unused test type','Unused test type','Admin','admin');`), /different/)
  assert.throws(() => sql(`select remove_product_type('Unused test type','Missing','Admin','admin');`), /replacement/)
  assert.equal(JSON.parse(sql(`select remove_product_type('Unused test type',null,'Admin','admin');`)).removed, 'Unused test type')
  assert.equal(value(`count(*) from product_types where name='Unused test type'`), 0)
  assert.equal(sql(`select has_function_privilege('authenticated','remove_product_type(text,text,text,text)','execute');`), 'f')
  assert.equal(sql(`select has_function_privilege('anon','remove_product_type(text,text,text,text)','execute');`), 'f')
  assert.equal(sql(`select has_function_privilege('service_role','remove_product_type(text,text,text,text)','execute');`), 't')
})
