import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createClient } from '@supabase/supabase-js'
import { exportTailorFirestore } from './export-tailor-firestore.mjs'
import { decodeFirestoreValue, serviceAccountAccessToken } from './preview-tailor-firebase.mjs'
import { tailorManagementQuery } from './tailor-supabase-management.mjs'

export function syncTransaction(syncId) {
  if (!/^[0-9a-f-]{36}$/.test(syncId)) throw new Error('Invalid sync identity.')
  return `begin;
set local lock_timeout='5s';
lock table public.tailor_floor_documents in access exclusive mode;
lock table public.tailor_production_costing_batches in share mode;
do $sync$
begin
  if exists(select 1 from tailor_floor_documents d full join
    (select * from tailor_firebase_sync_rows where sync_id='${syncId}' and source='backup') b
    using(collection_name,document_id)
    where (coalesce(d.collection_name,b.collection_name) in ('ledger','priority_tasks')
      or (coalesce(d.collection_name,b.collection_name)='config' and coalesce(d.document_id,b.document_id)='setup'))
    and (d.document_id is null or b.document_id is null or d.data is distinct from b.data or d.updated_at is distinct from b.updated_at))
  then raise exception 'Tailor records changed after backup. Sync aborted without changes.'; end if;
  if not exists(select 1 from tailor_firebase_sync_rows where sync_id='${syncId}' and source='firebase' and collection_name='config' and document_id='setup')
    or not exists(select 1 from tailor_firebase_sync_rows where sync_id='${syncId}' and source='firebase' and collection_name='ledger')
    or not exists(select 1 from tailor_firebase_sync_rows where sync_id='${syncId}' and source='firebase' and collection_name='priority_tasks')
  then raise exception 'Firebase snapshot is incomplete. Sync aborted.'; end if;
  if exists(select 1 from tailor_firebase_sync_rows s join tailor_floor_documents d using(collection_name,document_id)
    where s.sync_id='${syncId}' and s.source='firebase'
      and (d.data ? 'costingBatchId' or d.data ? 'costingReceiptId'
        or exists(select 1 from tailor_production_costing_batches b where b.task_id=d.document_id and d.collection_name='priority_tasks')))
  then raise exception 'Firebase ID collides with protected costed production. Sync aborted.'; end if;
  if exists(select 1 from pg_trigger where tgrelid='tailor_floor_documents'::regclass
    and tgname in ('tailor_guard_deleted_task','tailor_guard_live_task','tailor_guard_task_approval','tailor_inventory_delete_guard')
    and tgenabled<>'O')
  then raise exception 'Unexpected guard state. Sync aborted.'; end if;
end $sync$;
-- Only legacy document-action guards are suspended inside this locked transaction.
-- Cached-list generation, costed-record protection and all inventory/archive guards stay active.
alter table tailor_floor_documents disable trigger tailor_guard_deleted_task;
alter table tailor_floor_documents disable trigger tailor_guard_live_task;
alter table tailor_floor_documents disable trigger tailor_guard_task_approval;
alter table tailor_floor_documents disable trigger tailor_inventory_delete_guard;
delete from tailor_floor_documents d
where (d.collection_name in ('ledger','priority_tasks') or (d.collection_name='config' and d.document_id='setup'))
  and not (d.data ? 'costingBatchId' or d.data ? 'costingReceiptId')
  and not exists(select 1 from tailor_production_costing_batches b where b.task_id=d.document_id and d.collection_name='priority_tasks')
  and not exists(select 1 from tailor_firebase_sync_rows s where s.sync_id='${syncId}' and s.source='firebase'
    and s.collection_name=d.collection_name and s.document_id=d.document_id);
insert into tailor_floor_documents(collection_name,document_id,data,updated_at)
select collection_name,document_id,data,coalesce(updated_at,now()) from tailor_firebase_sync_rows
where sync_id='${syncId}' and source='firebase'
on conflict(collection_name,document_id) do update set data=excluded.data,updated_at=excluded.updated_at;
alter table tailor_floor_documents enable trigger tailor_guard_deleted_task;
alter table tailor_floor_documents enable trigger tailor_guard_live_task;
alter table tailor_floor_documents enable trigger tailor_guard_task_approval;
alter table tailor_floor_documents enable trigger tailor_inventory_delete_guard;
do $verify$
begin
  if exists(select 1 from tailor_firebase_sync_rows s left join tailor_floor_documents d using(collection_name,document_id)
    where s.sync_id='${syncId}' and s.source='firebase' and (d.document_id is null or d.data is distinct from s.data))
  then raise exception 'Firebase equality verification failed. Sync rolled back.'; end if;
end $verify$;
commit;`
}

export async function readFloor(admin) {
  const rows = []
  for (const collection of ['ledger','priority_tasks','config']) {
    for (let offset=0;;offset+=100) {
      let query=admin.from('tailor_floor_documents').select('collection_name,document_id,data,updated_at').eq('collection_name',collection)
      if(collection==='config') query=query.eq('document_id','setup')
      const {data,error}=await query.order('document_id').range(offset,offset+99)
      if(error || !Array.isArray(data)) throw new Error(`Tailor snapshot read failed (${error?.code || 'invalid response'}).`)
      rows.push(...data)
      if(data.length<100) break
    }
  }
  return rows
}

async function stage(admin, rows) {
  let batch=[],bytes=0
  async function flush() {
    if(!batch.length) return
    let remaining=batch
    for(let attempt=0;attempt<3&&remaining.length;attempt++) {
      const {error}=await admin.from('tailor_firebase_sync_rows').insert(remaining)
      if(!error) {remaining=[];break}
      console.log(`Staging request was not confirmed (${error.code || 'transport failure'}); checking persisted snapshot rows before retry.`)
      const pending=[]
      for(const row of remaining) {
        const {data,error:readError}=await admin.from('tailor_firebase_sync_rows').select('data').eq('sync_id',row.sync_id).eq('source',row.source).eq('collection_name',row.collection_name).eq('document_id',row.document_id).maybeSingle()
        if(readError) throw new Error(`Could not confirm staging after failure (${readError.code || 'transport failure'}). Active floor is unchanged.`)
        if(!data) pending.push(row)
        else if(!isDeepStrictEqual(data.data,row.data)) throw new Error('Persisted staging snapshot differs. Sync stopped before active floor replacement.')
      }
      remaining=pending
    }
    if(remaining.length) throw new Error('Private snapshot staging failed after confirmed retries. Active floor has not been replaced.')
    batch=[];bytes=0
  }
  for(const row of rows) {
    const size=Buffer.byteLength(JSON.stringify(row))
    if(batch.length && (bytes+size>400_000 || batch.length>=20)) await flush()
    batch.push(row);bytes+=size
  }
  await flush()
}

async function main() {
  const resume=process.argv[2]==='--resume-exact'
  if((!resume&&(process.argv.length!==4||process.argv[2]!=='--apply-exact')) || (resume&&process.argv.length!==5)) throw new Error('Usage: node --env-file=.env.local scripts/sync-tailor-firebase.mjs --apply-exact /private/backup/directory; or --resume-exact /private/backup/directory SYNC_ID')
  const directory=resolve(process.argv[3])
  const credentialPath=process.env.GOOGLE_APPLICATION_CREDENTIALS
  if(!credentialPath || !process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('Load the local credential and Supabase environment.')
  const admin=createClient(process.env.NEXT_PUBLIC_SUPABASE_URL,process.env.SUPABASE_SERVICE_ROLE_KEY,{auth:{persistSession:false,autoRefreshToken:false},global:{fetch:(url,options)=>fetch(url,{...options,signal:AbortSignal.timeout(120_000)})}})
  let backup,source,syncId
  if(resume) {
    syncId=process.argv[4]
    syncTransaction(syncId)
    const savedBackup=JSON.parse(readFileSync(resolve(directory,`${syncId}-backup.json`),'utf8'))
    const savedSource=JSON.parse(readFileSync(resolve(directory,`${syncId}-firebase.json`),'utf8'))
    if(savedBackup.syncId!==syncId || savedSource.syncId!==syncId) throw new Error('Saved snapshot identity mismatch.')
    backup=savedBackup.backup;source=savedSource.source
    console.log('Resuming the same privately captured snapshot; live baseline will be checked again before replacement.')
  } else {
    const token=await serviceAccountAccessToken(JSON.parse(readFileSync(credentialPath,'utf8')))
    console.log('Reading current Firebase snapshot for approved exact legacy sync.')
    const exported=await exportTailorFirestore({projectId:'tailordaily',accessToken:token,includeSubcollections:false,collectionsToRead:['ledger','priority_tasks','config']})
    backup=await readFloor(admin)
    source=exported.documents.filter(e=>/^(ledger|priority_tasks)\/[^/]+$/.test(e.path) || e.path==='config/setup').map(e=>{
    const [collection_name,document_id]=e.path.split('/')
    const data=decodeFirestoreValue({mapValue:{fields:e.document.fields || {}}})
    if(data.costingBatchId || data.costingReceiptId) throw new Error('Unexpected costing identity in Firebase. Sync stopped.')
    return {collection_name,document_id,data,updated_at:e.document.updateTime || null}
    })
    syncId=randomUUID()
  mkdirSync(directory,{recursive:true,mode:0o700})
  writeFileSync(resolve(directory,`${syncId}-backup.json`),JSON.stringify({syncId,backup},null,2),{flag:'wx',mode:0o600})
  writeFileSync(resolve(directory,`${syncId}-firebase.json`),JSON.stringify({syncId,source},null,2),{flag:'wx',mode:0o600})
  }
  console.log(`Private local backup saved. Source counts: ${JSON.stringify(Object.fromEntries(['ledger','priority_tasks','config'].map(c=>[c,source.filter(r=>r.collection_name===c).length])))}`)
  const staged=[]
  for(let offset=0;;offset+=500) {
    const {data,error}=await admin.from('tailor_firebase_sync_rows').select('source,collection_name,document_id').eq('sync_id',syncId).order('source').order('collection_name').order('document_id').range(offset,offset+499)
    if(error) throw new Error('Could not read staging progress. Active floor is unchanged.')
    staged.push(...data)
    if(data.length<500) break
  }
  const existing=new Set(staged.map(r=>`${r.source}/${r.collection_name}/${r.document_id}`))
  await stage(admin,backup.map(row=>({...row,sync_id:syncId,source:'backup'})).filter(r=>!existing.has(`${r.source}/${r.collection_name}/${r.document_id}`)))
  await stage(admin,source.map(row=>({...row,sync_id:syncId,source:'firebase'})).filter(r=>!existing.has(`${r.source}/${r.collection_name}/${r.document_id}`)))
  console.log('Snapshots staged privately. Applying one locked, verified transaction; inventory is untouched.')
  await tailorManagementQuery(syncTransaction(syncId))
  const actual=await readFloor(admin)
  for(const row of source) {
    const found=actual.find(r=>r.collection_name===row.collection_name&&r.document_id===row.document_id)
    if(!found || !isDeepStrictEqual(found.data,row.data)) throw new Error('Committed sync read-back differs from Firebase. Retain backup and investigate before further edits.')
  }
  const extras=actual.filter(r=>!source.some(s=>s.collection_name===r.collection_name&&s.document_id===r.document_id))
  if(extras.some(r=>!r.data.costingBatchId&&!r.data.costingReceiptId)) throw new Error('Unexpected app-only legacy records remain. Verify protected task references before claiming exact sync.')
  console.log(JSON.stringify({synced:true,syncId,firebaseDocuments:source.length,protectedAppRecords:extras.length,backupDirectory:directory,stockMovements:0},null,2))
}

if(process.argv[1] && import.meta.url===pathToFileURL(resolve(process.argv[1])).href) main().catch(error=>{console.error(`Sync failed: ${error.message}`);process.exitCode=1})
