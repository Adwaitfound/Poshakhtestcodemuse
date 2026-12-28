import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appModule } from './app-module.mjs'

const { formatServicePriceName } = appModule('./FCPrices')

test('service price names capitalize words and normalize underscores and hyphens', () => {
  assert.equal(formatServicePriceName('sherwani'), 'Sherwani')
  assert.equal(formatServicePriceName('waistcoat'), 'Waistcoat')
  assert.equal(formatServicePriceName('kurta_pajama'), 'Kurta Pajama')
  assert.equal(formatServicePriceName('mens-kurta'), 'Mens Kurta')
})
