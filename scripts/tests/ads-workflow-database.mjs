import { before, after } from 'node:test'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomUUID } from 'node:crypto'
import { Pool } from 'pg'
import { AdsLedger } from '../../src/ads/ledger.ts'

const directory = mkdtempSync(join(tmpdir(), 'poshakh-ads-workflow-'))
const port = 55457
let started = false, admin
const pools = []
const databases = new Map()
const clients = new Set()
before(async () => {
  execFileSync('initdb',['-D',directory,'-A','trust','-U','postgres'],{stdio:'pipe'})
  execFileSync('pg_ctl',['-D',directory,'-l',join(directory,'server.log'),'-o',`-p ${port} -h 127.0.0.1 -k /tmp`,'-w','start'],{stdio:'pipe'})
  started = true
  admin = new Pool({host:'127.0.0.1',port,user:'postgres',database:'postgres'})
  await admin.query('CREATE ROLE anon; CREATE ROLE authenticated')
})
after(async () => {
  for (const client of clients) client.release(true)
  for (const pool of pools) await pool.end()
  await admin?.end()
  if(started)execFileSync('pg_ctl',['-D',directory,'-m','immediate','-w','stop'],{stdio:'pipe'})
  rmSync(directory,{recursive:true,force:true})
})
export async function openTestLedger(key = ':memory:') {
  let pool = key === ':memory:' ? undefined : databases.get(key)
  let created = false
  if (!pool) {
    const database = 'ads_test_' + randomUUID().replaceAll('-','')
    await admin.query(`CREATE DATABASE ${database}`)
    pool = new Pool({host:'127.0.0.1',port,user:'postgres',database})
    pools.push(pool)
    if (key !== ':memory:') databases.set(key,pool)
    created = true
  }
  const client = await pool.connect()
  clients.add(client)
  const release = client.release.bind(client)
  client.release = destroy => { clients.delete(client); release(destroy) }
  if (created) await client.query(readFileSync('supabase/ads-migrations/20261116010000_ads_approval_ledger.sql','utf8'))
  await client.query('SET search_path=ads_control,pg_catalog')
  return new AdsLedger(client)
}
