import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { sql, reset } from './tailor-db.mjs'

beforeEach(() => { reset(); sql('truncate catalogue_photo_assets;') })
const path = `fc/${'a'.repeat(64)}.png`
const id = '00000000-0000-4000-8000-000000008001'
test('photo migration creates only a private bucket and service-only photo metadata', () => {
  assert.equal(sql(`select public from storage.buckets where id='catalogue-photos';`), 'f')
  sql(`insert into storage.objects(id,bucket_id) values('private-photo','catalogue-photos'),('existing-photo','images') on conflict do nothing;`)
  for (const role of ['anon', 'authenticated']) {
    assert.equal(sql(`select has_table_privilege('${role}','catalogue_photo_assets','SELECT');`), 'f')
    assert.equal(sql(`select has_function_privilege('${role}','register_catalogue_photo_asset(text,text,text,text)','EXECUTE');`), 'f')
    assert.equal(sql(`begin; set local role ${role}; select count(*) from storage.objects where bucket_id='catalogue-photos'; rollback;`), '0')
    assert.equal(sql(`begin; set local role ${role}; select count(*) from storage.objects where bucket_id='images'; rollback;`), '1')
    assert.throws(() => sql(`begin; set local role ${role}; insert into storage.objects(id,bucket_id) values('forbidden-${role}','catalogue-photos'); commit;`), /row-level security/)
  }
  assert.equal(sql(`select has_function_privilege('service_role','register_catalogue_photo_asset(text,text,text,text)','EXECUTE');`), 't')
})
test('registration rejects stale photos and stock-only changes preserve the cached photo', () => {
  sql(`insert into fc_fabrics(id,store_id,data) values('${id}','fc','{"imageUrl":"first","stockMeters":12.5}');`)
  assert.equal(sql(`select register_catalogue_photo_asset('fc','${id}','wrong','${path}');`), 'f')
  assert.equal(sql(`select register_catalogue_photo_asset('fc','${id}','first','${path}');`), 't')
  sql(`update fc_fabrics set data=jsonb_set(data,'{stockMeters}','10.5') where id='${id}';`)
  assert.equal(sql('select count(*) from catalogue_photo_assets;'), '1')
  assert.equal(sql(`select data->>'imageUrl' from fc_fabrics where id='${id}';`), 'first')
  sql(`update fc_fabrics set data=jsonb_set(data,'{imageUrl}','"second"') where id='${id}';`)
  assert.equal(sql('select count(*) from catalogue_photo_assets;'), '0')
  assert.equal(sql(`select register_catalogue_photo_asset('fc','${id}','first','${path}');`), 'f')
  assert.equal(sql(`select data->>'stockMeters' from fc_fabrics where id='${id}';`), '10.5')
  assert.throws(() => sql(`select register_catalogue_photo_asset('fc','${id}','second','../public/photo');`), /Invalid catalogue photo/)
})
test('deleting or moving products invalidates old photo links for both inventory sources', () => {
  sql(`update fabrics set "imageUrl"='online-photo' where id='outfit';`)
  const onlinePath = `online/${'b'.repeat(64)}.jpg`
  assert.equal(sql(`select register_catalogue_photo_asset('online','outfit','online-photo','${onlinePath}');`), 't')
  sql(`update fabrics set "imageUrl"='replacement' where id='outfit';`)
  assert.equal(sql('select count(*) from catalogue_photo_assets;'), '0')
  sql(`select register_catalogue_photo_asset('online','outfit','replacement','${onlinePath}'); delete from fabrics where id='outfit';`)
  assert.equal(sql('select count(*) from catalogue_photo_assets;'), '0')
  sql(`insert into fc_fabrics(id,store_id,data) values('${id}','fc','{"imageUrl":"first"}');
    select register_catalogue_photo_asset('fc','${id}','first','${path}');
    update fc_fabrics set store_id='br' where id='${id}';`)
  assert.equal(sql('select count(*) from catalogue_photo_assets;'), '0')
  assert.equal(sql(`select register_catalogue_photo_asset('fc','${id}','first','${path}');`), 'f')
})
