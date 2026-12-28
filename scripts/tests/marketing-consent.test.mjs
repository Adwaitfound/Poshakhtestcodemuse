import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { csvCell, metaAudienceRow, normalizeMarketingEmail, normalizeMarketingPhone } from '../../src/lib/marketing-consent.ts'

test('normalises Indian phone formats to E.164 and rejects junk', () => {
  for (const value of ['98765 43210', '+91 98765-43210', '919876543210', '09876543210']) assert.equal(normalizeMarketingPhone(value), '+919876543210')
  assert.equal(normalizeMarketingPhone('+44 7700 900123'), '+447700900123')
  for (const value of ['12345', '5876543210', '', null]) assert.equal(normalizeMarketingPhone(value), null)
})

test('normalises emails and hashes Meta audience rows without the plus sign', () => {
  assert.equal(normalizeMarketingEmail(' A@Test.COM '), 'a@test.com')
  assert.equal(normalizeMarketingEmail('not-an-email'), null)
  const [phone, email] = metaAudienceRow({ phone: '+919876543210', email: null })
  assert.equal(phone, createHash('sha256').update('919876543210').digest('hex'))
  assert.equal(email, '')
})

test('csv cells neutralise spreadsheet formulas but keep phone numbers', () => {
  assert.equal(csvCell('=HYPERLINK("x")'), `"'=HYPERLINK(""x"")"`)
  assert.equal(csvCell('+919876543210'), '+919876543210')
  assert.equal(csvCell('Asha, Pune'), '"Asha, Pune"')
})
