import { NextResponse } from 'next/server'

export function retiredTailorFloor() {
  return NextResponse.json(
    {
      error: 'Readymade Tailor Floor has been retired. Historical records are preserved.',
      code: 'READYMADE_TAILOR_FLOOR_RETIRED',
    },
    { status: 410, headers: { 'Cache-Control': 'no-store' } },
  )
}
