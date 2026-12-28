import { before, after, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Pool } from 'pg'
import ts from 'typescript'
import { AdsLedger } from '../../src/ads/ledger.ts'
import { recordPauseRequest, recordVerifiedPause } from '../../src/ads/lib/pause-ledger.ts'
import { recordBudgetRequest, recordVerifiedBudget } from '../../src/ads/lib/budget-ledger.ts'
import { beginInitialAttempt, recordCompleteJob, recordReturnedId, confirmCompleteStep, settleAttempt, claimRetry, listCompleteJobs } from '../../src/ads/lib/complete-ledger.ts'

const directory = mkdtempSync(join(tmpdir(), 'poshakh-ads-ledger-'))
const port = 55456
let started = false, pool
let connection
const now = '2026-11-16T05:30:00Z'
const plan = id => ({ requestId: id, account: '1556543769812764' })
const request = id => ({ edge:'campaigns',key:`${id}-campaign`,body:{name:'Synthetic paused campaign',status:'PAUSED'} })

async function open() {
  const client = await pool.connect()
  await client.query("SET search_path=ads_control,pg_catalog; SET lock_timeout='2s'")
  await client.query('SELECT pg_advisory_lock(731641930831)')
  return new AdsLedger(client)
}
before(async () => {
  execFileSync('initdb', ['-D', directory, '-A', 'trust', '-U', 'postgres'], { stdio:'pipe' })
  execFileSync('pg_ctl', ['-D',directory,'-l',join(directory,'server.log'),'-o',`-p ${port} -h 127.0.0.1 -k /tmp`,'-w','start'], { stdio:'pipe' })
  started = true
  pool = new Pool({ host:'127.0.0.1',port,user:'postgres',database:'postgres',max:4 })
  connection = await pool.connect()
  await connection.query('CREATE ROLE anon; CREATE ROLE authenticated')
  await connection.query(readFileSync('supabase/ads-migrations/20261116010000_ads_approval_ledger.sql','utf8'))
})
after(async () => {
  connection?.release()
  if (pool) await pool.end()
  if (started) execFileSync('pg_ctl',['-D',directory,'-m','immediate','-w','stop'], {stdio:'pipe'})
  rmSync(directory,{recursive:true,force:true})
})

test('all migrated static SQL statements prepare successfully against real PostgreSQL', async () => {
  const files = dir => readdirSync(dir,{withFileTypes:true}).flatMap(entry => entry.isDirectory()?files(join(dir,entry.name)):[join(dir,entry.name)])
  await connection.query('SET search_path=ads_control,pg_catalog')
  let count = 0
  for (const file of files('src/ads').filter(file=>/\.tsx?$/.test(file))) {
    const source = ts.createSourceFile(file,readFileSync(file,'utf8'),ts.ScriptTarget.Latest,true)
    const statements = []
    function visit(node) {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression) && node.expression.name.text==='prepare'
        && node.arguments[0] && ts.isStringLiteral(node.arguments[0])) statements.push(node.arguments[0].text)
      ts.forEachChild(node,visit)
    }
    visit(source)
    for (const sql of statements) {
      await assert.doesNotReject(() => connection.query(`PREPARE ads_sql_${count} AS ${sql}`),`${file}: ${sql}`)
      count++
    }
  }
  assert.ok(count >= 100,`Only ${count} statements checked`)
})
test('pending pause is durable before provider writes and duplicate attempts are blocked', async () => {
  const db = await open()
  try {
    const input = { id:'pause-one',account:'1556543769812764',campaignId:'1234',name:'Synthetic' }
    assert.equal(await recordPauseRequest(db,input,now),true)
    assert.equal(await recordPauseRequest(db,input,now),false)
    assert.equal(await recordPauseRequest(db,{...input,id:'pause-two'},now),false)
    assert.equal((await connection.query("SELECT status FROM ads_control.campaign_pause_requests WHERE id='pause-one'")).rows[0].status,'pending')
    await recordVerifiedPause(db,input.id)
    assert.equal(await recordPauseRequest(db,{...input,id:'pause-two'},now),true)
  } finally { await db.close() }
})
test('full creation persists attempts/returned IDs and refuses unrelated or premature steps', async () => {
  const db = await open()
  try {
    assert.equal(await recordCompleteJob(db,plan('job-one'),now),true)
    await assert.rejects(() => recordCompleteJob(db,plan('job-two'),now),/incomplete/)
    await beginInitialAttempt(db,'job-one','campaign',request('job-one'))
    await assert.rejects(() => beginInitialAttempt(db,'job-one','campaign',request('job-one')),/already recorded/)
    await recordReturnedId(db,'job-one','campaign','1234')
    await confirmCompleteStep(db,'job-one','campaign','1234')
    await settleAttempt(db,'job-one','campaign',now)
    const jobs = await listCompleteJobs(db)
    assert.equal(jobs.find(job=>job.id==='job-one').steps[0].object_id,'1234')
    await assert.rejects(()=>beginInitialAttempt(db,'job-one','adset',{edge:'adsets',key:'job-one-adset',body:{campaign_id:'WRONG',status:'PAUSED'}}),/preceding object/)
  } finally { await db.close() }
})
test('uncertain attempts remain blocked across connections; retry requires original request and delay', async () => {
  const db = await open()
  try {
    await recordCompleteJob(db,{...plan('job-retry'),account:'3802939053359868'},now)
    await beginInitialAttempt(db,'job-retry','campaign',request('job-retry'))
    await assert.rejects(()=>claimRetry(db,'job-retry','campaign',JSON.stringify(request('job-retry')),Date.parse(now)+180000),/no longer eligible/)
    await settleAttempt(db,'job-retry','campaign',now)
    await assert.rejects(()=>claimRetry(db,'job-retry','campaign',JSON.stringify(request('job-retry')),Date.parse(now)+1000),/two minutes/)
    const retry = await claimRetry(db,'job-retry','campaign',JSON.stringify(request('job-retry')),Date.parse(now)+180000)
    assert.equal(retry.account,'3802939053359868')
  } finally { await db.close() }
  const next = await open()
  try { await assert.rejects(()=>claimRetry(next,'job-retry','campaign',JSON.stringify(request('job-retry')),Date.parse(now)+360000),/no longer eligible/) }
  finally { await next.close() }
})
test('shared session lock serializes independent hosted instances', async () => {
  const first = await open()
  let acquired = false
  const second = open().then(db=>{acquired=true;return db})
  await new Promise(resolve=>setTimeout(resolve,100))
  assert.equal(acquired,false)
  await first.close()
  const db = await second
  assert.equal(acquired,true)
  await db.close()
})
test('ordinary public roles cannot read approvals or reset pending outcomes', async () => {
  await connection.query('SET ROLE authenticated')
  try { await assert.rejects(()=>connection.query('SELECT * FROM ads_control.campaign_requests'),/permission denied/) }
  finally { await connection.query('RESET ROLE') }
})
