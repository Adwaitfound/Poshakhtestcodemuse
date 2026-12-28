import type { Metadata } from 'next'
import { cookies } from 'next/headers'
import { createClient } from '@supabase/supabase-js'
import { SESSION_COOKIE, sessionFromCookieValue } from '@/lib/server-auth'
import { activeTeamSession } from '@/lib/team-auth'
import { canUseTeamStore } from '@/lib/team-access'
import { dailyReport } from '@/lib/daily-report'
import { loadReportStores, readReportLinkToken } from '@/lib/daily-report-server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const metadata: Metadata = { title: 'Poshakh daily report', robots: { index: false, follow: false } }

const bold = (text: string) => text.replace(/\*/g, '')

function Line({ line }: { line: string }) {
  const parts = line.replace(/^• /, '').split(/(\b\d{10}\b)/)
  return <>{parts.map((part, index) => /^\d{10}$/.test(part)
    ? <a key={index} href={`tel:+91${part}`} className="text-emerald-700 underline">{part}</a>
    : <span key={index}>{part}</span>)}</>
}

export default async function ReportPage({ params }: { params: { token: string } }) {
  const link = readReportLinkToken(decodeURIComponent(params.token))
  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\\n/g, '').trim()
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').replace(/\\n/g, '').trim()
  let report: ReturnType<typeof dailyReport> | null = null
  let error = ''
  let needsLogin = false
  if (!link) error = 'This report link has expired or is not valid. Send a fresh report from the app.'
  else if (!url || !key) error = 'The report service is not available right now.'
  else {
    // Customer names and phones are only shown to logged-in staff who can see these stores.
    const admin = createClient(url, key, { auth: { persistSession: false } })
    const live = await activeTeamSession(admin, sessionFromCookieValue(cookies().get(SESSION_COOKIE)?.value || '')).catch(() => ({ session: null }))
    const storeIds = live.session ? link.stores.filter(id => canUseTeamStore(live.session, id)) : []
    if (!live.session) { needsLogin = true; error = 'This report has customer details, so it only opens for Poshakh staff. Log in to the Poshakh app in this browser, then tap the report link again.' }
    else if (!storeIds.length) error = 'Your account cannot see this store\'s report.'
    else {
      try { report = dailyReport(await loadReportStores(admin, storeIds), link.slot, undefined, link.kind) }
      catch { error = 'Could not load orders. Refresh the page to try again.' }
    }
  }

  return (
    <main className="min-h-screen bg-[#f6f8f4] px-4 py-6 text-[#1d2b20]">
      <div className="mx-auto max-w-2xl">
        {error || !report ? <div role="alert" className="rounded-xl border border-red-200 bg-white p-4 text-sm text-red-700">
          <p>{error}</p>
          {needsLogin && <a href="/" className="mt-3 inline-block rounded-lg bg-[#1f4d2c] px-4 py-2 font-semibold text-white">Open Poshakh app to log in</a>}
        </div> : <>
          <h1 className="text-xl font-bold">{report.title}</h1>
          <p className="mb-4 text-xs text-[#5b6d5e]">Live from the app when opened. Tap a phone number to call.</p>
          {report.text.split('\n').slice(2).map((line, index) => {
            if (!line.trim()) return <div key={index} className="h-2" />
            if (line.startsWith('━━')) return <h2 key={index} className="mt-6 rounded-lg bg-[#1f4d2c] px-3 py-2 text-base font-bold text-white">{bold(line.replace(/━━/g, '').trim())}</h2>
            if (line.startsWith('*')) return <h3 key={index} className="mt-3 text-sm font-bold text-[#1f4d2c]">{bold(line)}</h3>
            if (line.startsWith('• ')) return <p key={index} className="border-b border-[#e3eae0] py-1.5 pl-2 text-sm"><Line line={line} /></p>
            return <p key={index} className="text-sm">{bold(line)}</p>
          })}
        </>}
      </div>
    </main>
  )
}
