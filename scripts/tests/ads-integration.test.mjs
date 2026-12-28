import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { createHmac } from 'node:crypto'
import { adsEnvironment } from '../../src/ads/environment.ts'
import { validateAdsDatabaseUrl } from '../../src/ads/ledger.ts'
import ts from 'typescript'

globalThis.adsTestCookie = ''
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === 'next/headers') return { url:'data:text/javascript,export const cookies=()=>({toString:()=>globalThis.adsTestCookie})', shortCircuit:true }
    if (specifier === 'next/navigation') return { url:'data:text/javascript,export const redirect=()=>{throw new Error("ADS_ACCESS_DENIED")}', shortCircuit:true }
    return next(specifier === 'next/server' ? 'next/server.js' : specifier, context)
  },
})
const { requireOperator } = await import('../../src/ads/lib/auth.ts')
const files = directory => readdirSync(directory,{withFileTypes:true}).flatMap(entry=>entry.isDirectory()?files(join(directory,entry.name)):[join(directory,entry.name)])

test('Ads uses only its namespaced credentials and has no main-app provider fallback', () => {
  process.env.META_ACCESS_TOKEN = 'main-must-not-be-used'
  process.env.SHOPIFY_ADMIN_ACCESS_TOKEN = 'main-must-not-be-used'
  delete process.env.POSHAKH_ADS_META_ACCESS_TOKEN
  delete process.env.POSHAKH_ADS_SHOPIFY_ADMIN_ACCESS_TOKEN
  assert.equal(adsEnvironment().META_ACCESS_TOKEN,undefined)
  assert.equal(adsEnvironment().SHOPIFY_ADMIN_ACCESS_TOKEN,undefined)
  process.env.POSHAKH_ADS_META_ACCESS_TOKEN = 'ads-fixture'
  assert.equal(adsEnvironment().META_ACCESS_TOKEN,'ads-fixture')
})

test('database validation pins the separate Ads project and rejects transaction/URL/TLS overrides', () => {
  const ref = 'bmuhozscfoeqtmiojvdb'
  for (const url of [`postgres://runtime:fixture@db.${ref}.supabase.co:5432/postgres`,`postgresql://runtime.${ref}:fixture@aws-1-ap-south-1.pooler.supabase.com:5432/postgres`]) {
    assert.doesNotThrow(()=>validateAdsDatabaseUrl(url,ref))
  }
  for (const [url,project] of [
    [`postgres://runtime:fixture@db.rhlwcjfryuivtlbrgnae.supabase.co/postgres`,'rhlwcjfryuivtlbrgnae'],
    [`postgres://runtime:fixture@db.${ref}.supabase.co/postgres`,undefined],
    [`postgres://runtime.other:fixture@aws-1-ap-south-1.pooler.supabase.com/postgres`,ref],
    [`postgres://runtime.${ref}:fixture@aws-1-ap-south-1.pooler.supabase.com:6543/postgres`,ref],
    [`postgres://runtime:fixture@db.${ref}.supabase.co.evil.example/postgres`,ref],
    [`postgres://runtime:fixture@db.${ref}.supabase.co/postgres?sslmode=no-verify`,ref],
    [`postgres://runtime:fixture@db.${ref}.supabase.co/postgres#override`,ref],
  ]) assert.throws(()=>validateAdsDatabaseUrl(url,project))
})

test('only signed, unexpired, explicitly allowed main admins can enter Ads', async () => {
  const oldSecret=process.env.POSHAKH_SESSION_SECRET, oldOperators=process.env.POSHAKH_ADS_OPERATOR_NAMES
  process.env.POSHAKH_SESSION_SECRET='integration-test-secret-not-production'
  const cookie = (user,expired=false) => {
    const payload=Buffer.from(JSON.stringify({...user,exp:Math.floor(Date.now()/1000)+(expired?-60:600)})).toString('base64url')
    return `poshakh-session=${payload}.${createHmac('sha256',process.env.POSHAKH_SESSION_SECRET).update(payload).digest('base64url')}`
  }
  try {
    process.env.POSHAKH_ADS_OPERATOR_NAMES='Adwait'
    for (const value of ['',cookie({name:'Adwait',role:'owner'}),cookie({name:'Adwait',role:'staff'}),cookie({name:'Other',role:'admin'}),cookie({name:'Adwait',role:'admin'},true),cookie({name:'Adwait',role:'admin'})+'tampered']) {
      globalThis.adsTestCookie=value
      await assert.rejects(requireOperator,/ADS_ACCESS_DENIED/)
    }
    globalThis.adsTestCookie=cookie({name:'Adwait',role:'admin'})
    assert.equal((await requireOperator()).name,'Adwait')
    delete process.env.POSHAKH_ADS_OPERATOR_NAMES
    await assert.rejects(requireOperator,/ADS_ACCESS_DENIED/)
  } finally {
    if(oldSecret===undefined)delete process.env.POSHAKH_SESSION_SECRET;else process.env.POSHAKH_SESSION_SECRET=oldSecret
    if(oldOperators===undefined)delete process.env.POSHAKH_ADS_OPERATOR_NAMES;else process.env.POSHAKH_ADS_OPERATOR_NAMES=oldOperators
    globalThis.adsTestCookie=''
  }
})

test('every exported Ads server action enforces operator authorization itself', () => {
  let count=0
  for(const file of files('src/ads/app').filter(file=>file.endsWith('.ts'))){
    const text=readFileSync(file,'utf8')
    if(!/^["']use server["'];/.test(text))continue
    const source=ts.createSourceFile(file,text,ts.ScriptTarget.Latest,true)
    for(const node of source.statements){
      if(!ts.isFunctionDeclaration(node)||!node.modifiers?.some(m=>m.kind===ts.SyntaxKind.ExportKeyword))continue
      assert.match(node.body?.statements[0]?.getText(source)||'',/await requireOperator\(\)/,`${file}: ${node.name?.text}`)
      count++
    }
  }
  assert.ok(count>=15,`Only ${count} actions checked`)
})

test('main header links to integrated Ads without bypassing pending Tailor saves', () => {
  const source=readFileSync('src/app/page.tsx','utf8')
  const link=source.indexOf('href="/ads"')
  assert.ok(link>0)
  assert.match(source.slice(link,link+1100),/aria-disabled=\{tailorSavePending\}/)
  assert.match(source.slice(link,link+1100),/if \(tailorSavePending\) event\.preventDefault\(\)/)
  assert.doesNotMatch(readFileSync('src/ads/app/campaign-budget/page.tsx','utf8'),/ADS_CREATION_LEDGER_PATH/)
  assert.doesNotMatch(readFileSync('src/ads/app/campaign-pause/page.tsx','utf8'),/ADS_CREATION_LEDGER_PATH/)
})
