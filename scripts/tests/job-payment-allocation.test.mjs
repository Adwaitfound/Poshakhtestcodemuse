import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const compiled = ts.transpileModule(readFileSync('src/lib/job-payment-allocation.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText
const module = { exports: {} }
new Function('require', 'module', 'exports', compiled)(() => { throw new Error('no imports expected') }, module, module.exports)
const { jobPaymentSummary, planJobCollection } = module.exports

// Simulated bill: 5 tailoring jobs, ₹1,000 advance already paid on the bill.
const fiveJobs = {
  totalBill: 10000, advancePaid: 1000, discountTotal: 0, items: [],
  garments: [
    { id: 'job-1', type: 'Kurta', quantity: 1, serviceCharge: 2000, addonCharges: 500 },
    { id: 'job-2', type: 'Blouse', quantity: 1, serviceCharge: 1200, addonCharges: 300 },
    { id: 'job-3', type: 'Suit', quantity: 1, serviceCharge: 2500, addonCharges: 0 },
    { id: 'job-4', type: 'Trousers', quantity: 1, serviceCharge: 1000, addonCharges: 0 },
    { id: 'job-5', type: 'Dupatta', quantity: 1, serviceCharge: 1500, addonCharges: 0 },
  ],
  jobPaymentAllocations: [],
}

test('customer takes 1 of 5 jobs: advance applies first, collect only that job balance', () => {
  const plan = planJobCollection(fiveJobs, 'job-1')
  assert.equal(plan.bucket.charge, 2500)
  assert.equal(plan.applyAdvance, 1000)
  assert.equal(plan.collectNow, 1500)
  assert.equal(plan.balanceAfter, 0)
  assert.equal(plan.otherBalance, 7500)
})

test('after collecting, that job is Paid and the other four stay separately payable', () => {
  const after = {
    ...fiveJobs, advancePaid: 2500,
    jobPaymentAllocations: [
      { id: 'a1', jobId: 'job-1', amount: 1000, source: 'advance' },
      { id: 'a2', jobId: 'job-1', amount: 1500, source: 'collection', paymentMode: 'UPI' },
    ],
  }
  const summary = jobPaymentSummary(after)
  assert.equal(summary.unallocatedAdvance, 0)
  assert.equal(summary.overAllocated, 0)
  const [first, ...rest] = summary.buckets
  assert.deepEqual([first.status, first.allocatedPaid, first.balance], ['Paid', 2500, 0])
  assert.equal(rest.reduce((sum, bucket) => sum + bucket.balance, 0), 7500)
  assert.ok(rest.every(bucket => bucket.status === 'Unpaid'))
  // The advance cannot be applied a second time to the next job.
  const next = planJobCollection(after, 'job-2')
  assert.equal(next.applyAdvance, 0)
  assert.equal(next.collectNow, 1500)
})

test('collecting more than this job balance is rejected (no charging for other jobs)', () => {
  assert.throws(() => planJobCollection(fiveJobs, 'job-1', 1500.01), /Collect between 0 and 1500/)
  const partial = planJobCollection(fiveJobs, 'job-1', 500)
  assert.equal(partial.balanceAfter, 1000)
})

test('discount is shared proportionally and buckets sum to the bill total', () => {
  const discounted = { ...fiveJobs, totalBill: 9000, discountTotal: 1000, advancePaid: 0 }
  const summary = jobPaymentSummary(discounted)
  assert.equal(summary.buckets.reduce((sum, bucket) => sum + bucket.charge, 0), 9000)
  assert.equal(summary.buckets[0].charge, 2250)
})

test('products bucket is separate from tailoring jobs', () => {
  const mixed = {
    ...fiveJobs, totalBill: 13000, advancePaid: 3000,
    items: [{ qty: 2.5, price: 1200 }],
  }
  const summary = jobPaymentSummary(mixed)
  assert.equal(summary.buckets[0].jobId, 'products')
  assert.equal(summary.buckets[0].charge, 3000)
  const plan = planJobCollection(mixed, 'job-3')
  assert.equal(plan.applyAdvance, 2500)
  assert.equal(plan.collectNow, 0)
})

test('SQL migration mirrors the allocation model and delivery guard', () => {
  const sql = readFileSync('supabase/migrations/202612310012_job_partial_delivery_payment.sql', 'utf8')
  assert.match(sql, /jobPaymentAllocations/)
  assert.match(sql, /job_payment/)
  assert.match(sql, /offline_job_charge/)
  assert.match(sql, /must be paid in full before delivery/)
  assert.match(sql, /job_payment_ready/)
})
