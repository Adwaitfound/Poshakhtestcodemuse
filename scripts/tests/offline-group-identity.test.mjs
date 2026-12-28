import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { reset, sql } from './tailor-db.mjs'

const source = readFileSync('supabase/migrations/20261102000000_shared_product_categories.sql', 'utf8')
const original = source.slice(source.indexOf('create or replace function public.save_offline_product_group(')).split('\n$$;')[0] + '\n$$;'
const migration = readFileSync('supabase/migrations/20261102020000_offline_group_identity_cast.sql', 'utf8')
const patch = migration.replace(/^begin;\n/, '').replace(/\ncommit;\s*$/, '')
const json = x => `'${JSON.stringify(x).replaceAll("'", "''")}'::jsonb`
const save = (id, members, version = null) => `select save_offline_product_group('${id}','br','Kurta colours',500,'Notes','photo',
  ${json(members)},${version ?? 'null'},'Test owner','owner','Kurta Set');`

beforeEach(() => {
  reset()
  sql('truncate offline_stock_group_history,offline_stock_groups;')
})

test('group identity patch is idempotent and changes no business rows or identifiers', () => {
  const before = sql(`select jsonb_build_object('fabrics',(select jsonb_agg(to_jsonb(f)) from fabrics f),
    'branches',(select jsonb_agg(to_jsonb(b)) from fc_fabrics b),'orders',(select jsonb_agg(to_jsonb(o)) from offline_orders o),
    'units',(select jsonb_agg(to_jsonb(u)) from inventory_units u),'events',(select jsonb_agg(to_jsonb(e)) from inventory_events e));`)
  sql(migration); sql(migration)
  assert.equal(sql(`select jsonb_build_object('fabrics',(select jsonb_agg(to_jsonb(f)) from fabrics f),
    'branches',(select jsonb_agg(to_jsonb(b)) from fc_fabrics b),'orders',(select jsonb_agg(to_jsonb(o)) from offline_orders o),
    'units',(select jsonb_agg(to_jsonb(u)) from inventory_units u),'events',(select jsonb_agg(to_jsonb(e)) from inventory_events e));`), before)
})

test('UUID branch IDs support grouping existing stock and adding zero-stock variants without quantity changes', () => {
  const existing = randomUUID(); const added = randomUUID(); const group = randomUUID()
  sql(`insert into fc_fabrics(id,store_id,data) values('${existing}','br',
    '{"name":"Existing kurta","itemType":"Kurta Set","quantity":2,"stockBreakdown":{"M":2},"sellingPrice":500}');
    select create_inventory_unit('GROUP-UUID','outfit','Existing kurta','${existing}',null,'M',null,1,'piece','br');`)
  const members = [{ id: existing, colourName: 'Blue' }, { id: added, colourName: 'Red', isNew: true, sizes: ['M', 'L'] }]
  sql(save(group, members))
  sql(save(group, [{ id: existing, colourName: 'Navy' }], 1))
  const rows = JSON.parse(sql(`select jsonb_agg(jsonb_build_object('id',id,'quantity',data->'quantity') order by id) from fc_fabrics;`))
  assert.equal(rows.find(row => row.id === existing).quantity, 2)
  assert.equal(rows.find(row => row.id === added).quantity, 0)
  assert.equal(sql("select current_quantity from inventory_units where barcode='GROUP-UUID';"), '1.000')
  assert.equal(sql(`select data->>'stockGroupId' from fc_fabrics where id='${added}';`), '')
  assert.equal(sql(`select version from offline_stock_groups where id='${group}';`), '2')
})

test('reproduces hosted text/UUID UNION failure, then saves arbitrary existing text IDs and new UUID IDs without casting identities', () => {
  const existing = 'firebase-existing-branch'; const added = randomUUID(); const group = randomUUID()
  const members = [{ id: existing, colourName: 'Blue' }, { id: added, colourName: 'Red', isNew: true, sizes: ['M'] }]
  const setup = `alter table fc_fabrics alter column id drop default;
    alter table fc_fabrics alter column id type text using id::text;
    insert into fc_fabrics(id,store_id,data) values('${existing}','br',
      '{"name":"Existing kurta","itemType":"Kurta Set","quantity":2,"stockBreakdown":{"M":2},"sellingPrice":500}');
    select create_inventory_unit('GROUP-TEXT','outfit','Existing kurta','${existing}',null,'M',null,1,'piece','br');`
  assert.throws(() => sql(`begin; ${setup} ${original} ${save(group, members)} rollback;`), /UNION types text and uuid/)
  const output = sql(`begin; ${setup} ${original} ${patch} ${save(group, members)}
    ${save(group, [{ id: existing, colourName: 'Navy' }], 1)}
    select jsonb_build_object('existing',(select jsonb_build_object('id',id,'quantity',data->'quantity') from fc_fabrics where id='${existing}'),
      'added',(select jsonb_build_object('id',id,'quantity',data->'quantity','group',data->>'stockGroupId') from fc_fabrics where id='${added}'),
      'unit',(select jsonb_build_object('product',product_id,'quantity',current_quantity) from inventory_units where barcode='GROUP-TEXT'),
      'version',(select version from offline_stock_groups where id='${group}'));
    rollback;`)
  const result = output.split('\n').filter(row => row.startsWith('{')).map(row => JSON.parse(row)).find(row => row.existing)
  assert.deepEqual(result.existing, { id: existing, quantity: 2 })
  assert.deepEqual(result.added, { id: added, quantity: 0, group: null })
  assert.deepEqual(result.unit, { product: existing, quantity: 1 })
  assert.equal(result.version, 2)
  assert.equal(sql("select format_type(atttypid,atttypmod) from pg_attribute where attrelid='fc_fabrics'::regclass and attname='id';"), 'uuid')
})
