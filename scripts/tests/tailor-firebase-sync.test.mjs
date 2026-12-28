import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { syncTransaction } from '../sync-tailor-firebase.mjs'

test('exact Firebase sync is atomic, backed up, preserves costed work and restores all guards', async t => {
  const directory=mkdtempSync(join(process.cwd(),'.poshakh-tailor-test-sync-'))
  const port=55449
  let started=false
  const url=`postgresql://postgres@127.0.0.1:${port}/postgres`
  const args=[url,'-X','-v','ON_ERROR_STOP=1','-At']
  const sql=query=>execFileSync('psql',args,{input:query,encoding:'utf8',stdio:['pipe','pipe','pipe']})
  const id='00000000-0000-4000-8000-000000000001'
  try {
    execFileSync('initdb',['-D',directory,'-A','trust','-U','postgres'],{stdio:'ignore'})
    execFileSync('pg_ctl',['-D',directory,'-l',join(directory,'log'),'-o',`-p ${port} -h 127.0.0.1 -k "${process.cwd()}"`,'-w','start'],{stdio:'ignore'})
    started=true
    sql(`create role anon;create role authenticated;create role service_role;
      create table tailor_floor_documents(collection_name text,document_id text,data jsonb,updated_at timestamptz,primary key(collection_name,document_id));
      create table tailor_production_costing_batches(task_id text primary key);
      create function fixture_guard() returns trigger language plpgsql as $$begin raise exception 'Guard active';end$$;
      create function fixture_costing_guard() returns trigger language plpgsql as $$begin
        if tg_op='DELETE' then
          if old.data ? 'costingBatchId' then raise exception 'Costed record protected';end if;return old;
        end if;
        if tg_op='UPDATE' and old.data ? 'costingBatchId' then raise exception 'Costed record protected';end if;return new;end$$;
      create trigger tailor_guard_costing_documents before update or delete on tailor_floor_documents for each row execute function fixture_costing_guard();`)
    for(const name of ['tailor_guard_deleted_task','tailor_guard_live_task','tailor_guard_task_approval','tailor_inventory_delete_guard']) sql(`create trigger ${name} before insert or update or delete on tailor_floor_documents for each row execute function fixture_guard();alter table tailor_floor_documents disable trigger ${name};`)
    execFileSync('psql',[...args,'-f','supabase/migrations/20261031040000_tailor_firebase_sync_archive.sql'],{stdio:'ignore'})
    sql(`insert into tailor_floor_documents values
      ('ledger','old','{"inventoryVersion":"1"}',now()),
      ('priority_tasks','changed','{"quantity":2}',now()),
      ('priority_tasks','costed','{"costingBatchId":"batch"}',now()),
      ('config','setup','{"products":[]}',now());
      insert into tailor_production_costing_batches values('costed');
      insert into tailor_firebase_sync_rows select '${id}','backup',collection_name,document_id,data,updated_at from tailor_floor_documents;
      insert into tailor_firebase_sync_rows values
      ('${id}','firebase','ledger','new','{"amount":100}',now()),
      ('${id}','firebase','priority_tasks','changed','{"quantity":5}',now()),
      ('${id}','firebase','config','setup','{"products":["new"]}',now());`)
    for(const name of ['tailor_guard_deleted_task','tailor_guard_live_task','tailor_guard_task_approval','tailor_inventory_delete_guard']) sql(`alter table tailor_floor_documents enable trigger ${name};`)
    await t.test('replaces conflicts, removes archived legacy only records and preserves protected costed record',()=>{
      sql(syncTransaction(id))
      assert.equal(sql(`select data->>'quantity' from tailor_floor_documents where document_id='changed'`).trim(),'5')
      assert.equal(sql(`select count(*) from tailor_floor_documents where document_id='old'`).trim(),'0')
      assert.equal(sql(`select count(*) from tailor_firebase_sync_rows where source='backup' and document_id='old'`).trim(),'1')
      assert.equal(sql(`select count(*) from tailor_floor_documents where document_id='costed'`).trim(),'1')
      assert.equal(sql(`select count(*) from pg_trigger where tgrelid='tailor_floor_documents'::regclass and tgenabled<>'O'`).trim(),'0')
    })
    await t.test('stale baseline fails without touching current records or leaving guards disabled',()=>{
      const result=spawnSync('psql',args,{input:syncTransaction(id),encoding:'utf8'})
      assert.notEqual(result.status,0)
      assert.match(result.stderr,/changed after backup/)
      assert.equal(sql(`select data->>'quantity' from tailor_floor_documents where document_id='changed'`).trim(),'5')
      assert.equal(sql(`select count(*) from pg_trigger where tgrelid='tailor_floor_documents'::regclass and tgenabled<>'O'`).trim(),'0')
    })
    await t.test('Firebase collision with new costed task aborts before any modifications',()=>{
      sql(`delete from tailor_firebase_sync_rows where sync_id='${id}' and source='backup';
        insert into tailor_firebase_sync_rows select '${id}','backup',collection_name,document_id,data,updated_at from tailor_floor_documents;
        insert into tailor_firebase_sync_rows values('${id}','firebase','priority_tasks','costed','{}',now());`)
      const result=spawnSync('psql',args,{input:syncTransaction(id),encoding:'utf8'})
      assert.notEqual(result.status,0)
      assert.match(result.stderr,/collides with protected/)
      assert.equal(sql(`select count(*) from tailor_floor_documents where data ? 'costingBatchId'`).trim(),'1')
    })
  } finally {
    if(started) execFileSync('pg_ctl',['-D',directory,'-m','fast','-w','stop'],{stdio:'ignore'})
    rmSync(directory,{recursive:true,force:true})
  }
})
