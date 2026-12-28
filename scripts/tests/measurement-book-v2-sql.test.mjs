import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sql } from './tailor-db.mjs'

const q = value => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`
const book = () => ({
  version: 2, layout: 'landscape', background: 'lined',
  layers: [{ id: 'layer-1', name: 'Design', visible: true }],
  strokes: [{ color: '#123456', width: 4, points: [[10, 20], [30, 40]], layerId: 'layer-1' }],
  images: [{ src: '/fabric.jpg', label: 'fabric', x: 10, y: 10, width: 300, height: 300, layerId: 'layer-1', rotation: 15 }],
  texts: [{ text: 'Neckline', x: 100, y: 120, size: 40, color: '#111827', rotation: 0, layerId: 'layer-1' }],
})

test('database accepts both the original and layered drawing formats', () => {
  const legacy = { version: 1, background: 'lined', strokes: [], images: [] }
  assert.equal(sql(`select public.validate_measurement_book(${q(legacy)}); select public.validate_measurement_book(${q(book())}); select public.measurement_book_v2_ready()`), 't')
})

test('database rejects invalid layers, references and text', () => {
  const missingLayer = book()
  missingLayer.texts[0].layerId = 'missing'
  assert.throws(() => sql(`select public.validate_measurement_book(${q(missingLayer)})`), /Invalid drawing text/)
  const duplicate = book()
  duplicate.layers.push(duplicate.layers[0])
  assert.throws(() => sql(`select public.validate_measurement_book(${q(duplicate)})`), /Invalid drawing layer/)
  const badRotation = book()
  badRotation.images[0].rotation = 181
  assert.throws(() => sql(`select public.validate_measurement_book(${q(badRotation)})`), /Invalid image rotation/)
  const badText = book()
  badText.texts[0].text = 'line one\nline two'
  assert.throws(() => sql(`select public.validate_measurement_book(${q(badText)})`), /Invalid drawing text/)
})
