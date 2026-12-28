import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appModule } from './app-module.mjs'
const { tailorPayouts } = appModule('@/lib/tailor-payouts')

const job = (patch) => ({ id: Math.random().toString(36), type: 'Kurta', quantity: 1, tailorName: 'Azim', ...patch })
const received = at => [{ action: 'assign', at: '2026-11-01T05:00:00Z' }, { action: 'receive', at }]

test('payouts count garments received back in the period at the saved or current rate', () => {
  const orders = [
    { id: 'a', orderNumber: 'FC-1', customerName: 'Riya', orderDate: '2026-10-20', garments: [
      job({ tailoringStage: 'Delivered', tailorCost: 300, tailoringHistory: received('2026-11-05T10:00:00Z') }),
      job({ tailoringStage: 'Ready', quantity: 2, tailoringHistory: received('2026-11-30T20:00:00Z') }),
      job({ tailoringStage: 'QC', type: 'Dress', tailoringHistory: received('2026-11-06T10:00:00Z') }),
      job({ tailoringStage: 'Delivered', tailoringHistory: received('2026-10-31T10:00:00Z') }),
      job({ tailoringStage: 'Sent to tailor' }),
      job({ tailoringStage: 'Taken', tailorName: undefined }),
      job({ tailoringStage: 'Ready', tailorName: 'Someone else', tailoringHistory: received('2026-11-05T10:00:00Z') }),
    ] },
    { id: 'c', status: 'Cancelled', garments: [job({ tailoringStage: 'Delivered', tailoringHistory: received('2026-11-05T10:00:00Z') })] },
  ]
  const [azim, allaudin] = tailorPayouts(orders, ['Azim', 'Allaudin'], { Azim: { kurta: 350 } }, '2026-11-01', '2026-11-30')
  // Received 30 Nov 20:00 UTC is 1 Dec in India, so it falls outside November.
  assert.deepEqual(azim.stitched, { garments: 2, amount: 300, missingRate: 1 })
  assert.deepEqual(azim.withTailor, { garments: 1, amount: 350, missingRate: 0 })
  assert.equal(azim.stitchedJobs.find(line => line.garment === 'Kurta').rateSource, 'Saved at assignment')
  assert.deepEqual(allaudin.stitched, { garments: 0, amount: 0, missingRate: 0 })
  const december = tailorPayouts(orders, ['Azim'], { Azim: { Kurta: 350 } }, '2026-12-01', '2026-12-31')[0]
  assert.deepEqual(december.stitched, { garments: 2, amount: 700, missingRate: 0 })
})

test('outfit cost wins over every rate and the outfit-type cost fills the rest', () => {
  const set = job({ id: 'set', tailoringStage: 'Ready', tailorCost: 300, tailoringHistory: received('2026-11-05T10:00:00Z') })
  const typed = job({ id: 'typed', type: 'Dress', quantity: 2, tailoringStage: 'Ready', tailoringHistory: received('2026-11-05T10:00:00Z') })
  const [azim] = tailorPayouts([{ id: 'o', garments: [set, typed] }], ['Azim'], { Azim: { Kurta: 350 } }, '2026-11-01', '2026-11-30',
    { overrides: new Map([['o:set', 2000]]), serviceRates: { dress: 400 } })
  assert.deepEqual(azim.stitched, { garments: 3, amount: 2800, missingRate: 0 })
  assert.deepEqual(azim.stitchedJobs.map(line => line.rateSource).sort(), ['Current rate', 'Set on this outfit'])
})
