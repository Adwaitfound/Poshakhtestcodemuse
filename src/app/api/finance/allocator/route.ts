import { NextRequest, NextResponse } from 'next/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const SUPABASE_URL = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const SERVICE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()

async function rest(path: string) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` },
    cache: 'no-store',
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`PostgREST ${res.status}: ${text}`)
  return text ? JSON.parse(text) : []
}

function isoDaysAgo(days: number): string {
  const d = new Date()
  d.setDate(d.getDate() - days)
  return d.toISOString().split('T')[0]
}

function stockTotal(bd: any): number {
  if (!bd || typeof bd !== 'object') return 0
  return Object.values(bd as Record<string, any>).reduce((s: number, v) => s + (parseInt(String(v)) || 0), 0)
}

export async function GET(req: NextRequest) {
  try {
    const url = new URL(req.url)
    const bufferDays = Number(url.searchParams.get('buffer') || 5)
    const velocityWindow = Number(url.searchParams.get('velocityDays') || 30)
    const samplingWindow = 7

    const since30 = isoDaysAgo(velocityWindow)
    const since7 = isoDaysAgo(samplingWindow)

    // --- 1. Orders in last 30 days for velocity + revenue
    const orders: any[] = await rest(
      `production_orders?select=outfitId,outfitName,size,quantity,finalSellingPrice,sellingPrice,createdAt,status&createdAt=gte.${since30}&limit=20000`
    )

    // --- 2. Outfits catalog
    const outfits: any[] = await rest(
      `fabrics?select=id,name,sku,stockBreakdown,stitchingCost,lengthRequiredPerOutfit,sellingPrice,reorderPoint,type&type=eq.outfit&limit=5000`
    )
    const outfitById = new Map<string, any>()
    const outfitByName = new Map<string, any>()
    outfits.forEach(o => {
      outfitById.set(o.id, o)
      if (o.name) outfitByName.set(o.name.trim().toLowerCase(), o)
    })

    // --- 3. Fabric purchases in last 7 days (sampling avg ₹/m)
    const vendorBuys: any[] = await rest(
      `vendor_orders?select=fabricId,fabricName,vendorName,quantityMeters,costPerMeter,totalCost,status,createdAt&createdAt=gte.${since7}&limit=2000`
    ).catch(() => [])

    // --- 3b. Production batches currently at tailor (status = In Progress) → real active stitching demand
    const pendingBatches: any[] = await rest(
      `production_batches?select=outfitId,outfitName,totalPieces,sizeBreakdown,status,createdAt,stitchingCostTotal,fabricCostPerPiece,totalCostPerPiece,tailorName,vendorName&status=ilike.In%20Progress&limit=5000`
    ).catch(() => [])

    // Group batches by outfit using totalPieces + sizeBreakdown + costs
    type StitchBatch = { outfitId: string; outfitName: string; pieces: number; sizes: Record<string, number>; stitchingCost: number; fabricCost: number; totalCost: number; tailorName: string }
    const groupBatchesByOutfit = (rows: any[]): StitchBatch[] => {
      const map = new Map<string, StitchBatch>()
      for (const b of rows) {
        const key = b.outfitId || `name:${b.outfitName || 'unknown'}`
        const qty = Number(b.totalPieces) || 0
        const stitching = Number(b.stitchingCostTotal) || 0
        const fabricCostPc = Number(b.fabricCostPerPiece) || 0
        const totalCostPc = Number(b.totalCostPerPiece) || 0
        const bd: Record<string, number> = {}
        if (b.sizeBreakdown && typeof b.sizeBreakdown === 'object') {
          for (const [sz, n] of Object.entries(b.sizeBreakdown as Record<string, any>)) {
            const v = Number(n) || 0
            if (v > 0) bd[sz] = v
          }
        }
        const existing = map.get(key)
        if (existing) {
          existing.pieces += qty
          existing.stitchingCost += stitching
          existing.fabricCost += fabricCostPc * qty
          existing.totalCost += totalCostPc * qty
          for (const [sz, n] of Object.entries(bd)) {
            existing.sizes[sz] = (existing.sizes[sz] || 0) + n
          }
        } else {
          map.set(key, {
            outfitId: b.outfitId || '',
            outfitName: b.outfitName || 'Unknown',
            pieces: qty,
            sizes: Object.keys(bd).length ? bd : {},
            stitchingCost: stitching,
            fabricCost: fabricCostPc * qty,
            totalCost: totalCostPc * qty,
            tailorName: b.tailorName || b.vendorName || '',
          })
        }
      }
      return Array.from(map.values()).sort((a, b) => b.pieces - a.pieces)
    }
    const activeStitching = groupBatchesByOutfit(pendingBatches)
    // pendingFulfillment not used for batches — clear it
    const pendingFulfillment: { outfitId: string; outfitName: string; pieces: number; sizes: Record<string, number>; stitchingCost: number; fabricCost: number; totalCost: number; tailorName: string }[] = []

    const totalMeters = vendorBuys.reduce((s, v) => s + (Number(v.quantityMeters) || 0), 0)
    const totalSpend = vendorBuys.reduce((s, v) => s + (Number(v.totalCost) || (Number(v.costPerMeter) || 0) * (Number(v.quantityMeters) || 0)), 0)
    const weekAvgPerMeter = totalMeters > 0 ? totalSpend / totalMeters : 0
    const vendorBreakdown: Record<string, { meters: number; spend: number; avgPerMeter: number }> = {}
    vendorBuys.forEach(v => {
      const name = v.vendorName || 'Unknown'
      const b = vendorBreakdown[name] || (vendorBreakdown[name] = { meters: 0, spend: 0, avgPerMeter: 0 })
      b.meters += Number(v.quantityMeters) || 0
      b.spend += Number(v.totalCost) || (Number(v.costPerMeter) || 0) * (Number(v.quantityMeters) || 0)
      b.avgPerMeter = b.meters > 0 ? b.spend / b.meters : 0
    })

    // --- 4. Velocity per outfit: pieces/day over window
    const velocity: Record<string, { outfitId: string; outfitName: string; pieces: number; revenue: number }> = {}
    let totalRevenue30 = 0
    orders.forEach(o => {
      const qty = Number(o.quantity) || 1
      const rev = Number(o.finalSellingPrice) || Number(o.sellingPrice) || 0
      if ((o.status || '').toLowerCase().includes('cancel')) return
      totalRevenue30 += rev
      const key = o.outfitId || `name:${o.outfitName || 'unknown'}`
      const v = velocity[key] || (velocity[key] = { outfitId: o.outfitId || '', outfitName: o.outfitName || 'Unknown', pieces: 0, revenue: 0 })
      v.pieces += qty
      v.revenue += rev
    })

    // --- 5. Stitch queue: for each outfit with velocity, compute needed for bufferDays
    const stitchQueue: Array<{
      outfitId: string
      outfitName: string
      velocityPerDay: number
      currentStock: number
      needed: number
      stitchingCost: number
      fabricMeters: number
      stitchingSpend: number
    }> = []

    Object.values(velocity).forEach(v => {
      if (v.pieces === 0) return
      const outfit = (v.outfitId ? outfitById.get(v.outfitId) : null)
        ?? outfitByName.get((v.outfitName || '').trim().toLowerCase())
      const stock = outfit ? stockTotal(outfit.stockBreakdown) : 0
      const perDay = v.pieces / velocityWindow
      const forecast = perDay * bufferDays
      const needed = Math.max(0, Math.ceil(forecast - stock))
      if (needed <= 0) return
      const stitchingCost = Number(outfit?.stitchingCost) || 0
      const fabricM = Number(outfit?.lengthRequiredPerOutfit) || 0
      stitchQueue.push({
        outfitId: v.outfitId,
        outfitName: outfit?.name || v.outfitName,
        velocityPerDay: Number(perDay.toFixed(2)),
        currentStock: stock,
        needed,
        stitchingCost,
        fabricMeters: needed * fabricM,
        stitchingSpend: needed * stitchingCost,
      })
    })
    stitchQueue.sort((a, b) => b.needed - a.needed)

    // --- 6. Low-stock (reorder) flag on outfits
    const lowStock = outfits
      .map(o => ({
        outfitId: o.id,
        outfitName: o.name,
        currentStock: stockTotal(o.stockBreakdown),
        reorderPoint: Number(o.reorderPoint) || 0,
      }))
      .filter(o => o.reorderPoint > 0 && o.currentStock <= o.reorderPoint)

    const queueTotals = stitchQueue.reduce(
      (a, s) => {
        a.pieces += s.needed
        a.meters += s.fabricMeters
        a.stitching += s.stitchingSpend
        return a
      },
      { pieces: 0, meters: 0, stitching: 0 }
    )

    return NextResponse.json({
      ok: true,
      window: { velocityDays: velocityWindow, samplingDays: samplingWindow, bufferDays },
      sampling: {
        totalMeters,
        totalSpend,
        weekAvgPerMeter,
        vendorCount: Object.keys(vendorBreakdown).length,
        vendorBreakdown,
      },
      activeStitching,
      pendingFulfillment,
      stitchQueue,
      queueTotals,
      lowStock,
      revenue: { last30: totalRevenue30, perDay: totalRevenue30 / velocityWindow, projectedMonth: (totalRevenue30 / velocityWindow) * 30 },
      counts: { orders: orders.length, outfits: outfits.length, vendorBuys: vendorBuys.length, atTailor: pendingBatches.length, placed: 0 },
    })
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message || String(e) }, { status: 500 })
  }
}
