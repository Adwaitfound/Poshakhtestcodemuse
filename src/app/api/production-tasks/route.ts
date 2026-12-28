import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

function retired() {
  return NextResponse.json({ error: 'Production Tasks was cancelled. Use Tailor Floor instead.' }, {
    status: 410, headers: { 'Cache-Control': 'private, no-store' },
  })
}

export const GET = retired
export const POST = retired
