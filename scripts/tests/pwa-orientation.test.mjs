import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('installed app allows device rotation', () => {
  const manifest = JSON.parse(readFileSync('public/manifest.json', 'utf8'))
  assert.equal(manifest.display, 'standalone')
  assert.equal(manifest.orientation, 'any')
})
