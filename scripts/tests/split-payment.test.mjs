import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appModule } from './app-module.mjs'

const { emptySplitPayment, splitPaymentParts } = appModule('@/lib/split-payment')

test('validates split amounts against the paid amount in paise', () => {
  const amounts = { ...emptySplitPayment(), Cash: '5000', UPI: '3000', Card: '2000' }
  assert.deepEqual(splitPaymentParts(amounts, 10000), [
    { paymentMode: 'Cash', amount: 5000 }, { paymentMode: 'UPI', amount: 3000 }, { paymentMode: 'Card', amount: 2000 },
  ])
  assert.throws(() => splitPaymentParts(amounts, 9999), /must equal/)
  assert.throws(() => splitPaymentParts({ ...amounts, UPI: '2.001' }, 7002.001), /two decimal/)
  assert.throws(() => splitPaymentParts({ ...emptySplitPayment(), Cash: '100' }, 100), /at least two/)
  assert.deepEqual(splitPaymentParts({ ...emptySplitPayment(), Cash: '0.1', UPI: '0.2' }, 0.3).map(p => p.amount), [0.1, 0.2])
})
