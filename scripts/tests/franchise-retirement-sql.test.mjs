import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { sql, reset } from './tailor-db.mjs'

test('retirement archives franchise data, blocks stale clients and preserves active stock operations', () => {
  reset()
  sql(`create table franchises(id text primary key,login_key text);
    create table expenses(id text primary key,franchise_id text,amount numeric);
    create table variation_orders(id text primary key,franchise_id text);
    insert into franchises values('old','Franchise_Old');
    insert into expenses values('history','old',200),('online',null,100);
    insert into franchise_orders(id,franchise_id,total_amount) values('00000000-0000-4000-8000-000000008800','old',1000);
    insert into franchise_stock(franchise_id,item_name,quantity) values('old','Historical piece',2);
    select create_inventory_unit('ARCHIVED-UNIT','outfit','Historical piece','outfit',null,'M',null,1,'piece','franchise','old','Old location','Test','{}');
    select register_inventory_labels('[{"barcode":"ACTIVE-UNIT","productId":"outfit","itemName":"Test outfit","size":"M","unitType":"outfit","locationType":"fc"}]','Test');`)
  const snapshot = () => sql(`select jsonb_build_object(
    'franchises',(select jsonb_agg(to_jsonb(t)) from franchises t),
    'stock',(select jsonb_agg(to_jsonb(t)) from franchise_stock t),
    'orders',(select jsonb_agg(to_jsonb(t)) from franchise_orders t),
    'unit',(select to_jsonb(t) from inventory_units t where barcode='ARCHIVED-UNIT'));`)
  const before = snapshot()
  const migration = readFileSync('supabase/migrations/20261030060000_retire_franchise.sql', 'utf8')
  sql(migration)
  sql(migration)
  assert.equal(snapshot(), before)
  for (const table of ['franchises', 'franchise_stock', 'franchise_orders']) {
    for (const role of ['anon', 'authenticated']) {
      assert.equal(sql(`select has_table_privilege('${role}','${table}','INSERT');`), 'f')
      assert.equal(sql(`select has_table_privilege('${role}','${table}','UPDATE');`), 'f')
      assert.equal(sql(`select has_table_privilege('${role}','${table}','DELETE');`), 'f')
    }
    assert.throws(() => sql(`delete from ${table};`), /read-only/)
    assert.throws(() => sql(`truncate ${table};`), /read-only/)
  }
  assert.equal(sql(`select has_function_privilege('service_role','universal_franchise_bill(uuid,text,jsonb,jsonb,numeric,text,text)','EXECUTE');`), 'f')
  assert.throws(() => sql(`update inventory_units set location_type='fc' where barcode='ARCHIVED-UNIT';`), /archived/)
  assert.throws(() => sql(`delete from inventory_units where barcode='ARCHIVED-UNIT';`), /archived/)
  assert.throws(() => sql(`select universal_inventory_operation('00000000-0000-4000-8000-000000008810','send','["ACTIVE-UNIT"]','Test','admin','franchise','old','Retired transfer');`), /archived/)
  assert.equal(sql(`select status from inventory_units where barcode='ACTIVE-UNIT';`), 'available')
  assert.equal(sql(`select count(*) from inventory_events where reference_id='00000000-0000-4000-8000-000000008810';`), '0')
  assert.throws(() => sql(`select create_inventory_unit('NEW-RETIRED','outfit','Invalid new piece','outfit',null,'M',null,1,'piece','franchise','old','Old location','Test','{}');`), /archived/)
  assert.throws(() => sql(`update expenses set amount=0 where id='history';`), /read-only/)
  assert.throws(() => sql(`insert into variation_orders values('new','old');`), /read-only/)
  sql(`update expenses set amount=150 where id='online';`)
  sql(`select universal_inventory_operation('00000000-0000-4000-8000-000000008811','send','["ACTIVE-UNIT"]','Test','admin','br',null,'Active transfer');
    select universal_inventory_operation('00000000-0000-4000-8000-000000008812','receive','["ACTIVE-UNIT"]','Test','admin');`)
  assert.equal(sql(`select location_type||':'||status from inventory_units where barcode='ACTIVE-UNIT';`), 'br:available')
  assert.equal(snapshot(), before)
})
