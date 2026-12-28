import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)
const React = require('react')
function load(path, dependencies = {}) {
  const module = { exports: {} }
  const code = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  new Function('require', 'module', 'exports', code)(name => dependencies[name] || appModule(name) || require(name), module, module.exports)
  return module.exports
}

function route(user, rows = [], failure = null) {
  const calls = []
  const admin = { from(table) {
    assert.equal(table, 'fabrics')
    return {
      select(columns) { assert.equal(columns, 'id,data'); return this },
      or(filter) { assert.equal(filter, 'name.is.null,name.eq.'); return this },
      order(column) { assert.equal(column, 'id'); return this },
      async range(start, end) { calls.push([start, end]); return { data: rows.slice(start, end + 1), error: failure } },
    }
  } }
  return { calls, ...load('src/app/api/inventory/legacy-review/route.ts', {
    'next/server': { NextResponse: { json: (body, options) => Response.json(body, options) } },
    '@/lib/server-auth': { getSessionUser: () => user },
    '@/lib/team-server': { teamAdminClient: () => admin },
  }) }
}

test('only admins may review recovered records; quantities and photos are historical, not live stock', async () => {
  const row = { id: 'legacy', data: { name: 'Old earrings', type: 'outfit', sku: 'OLD',
    stockBreakdown: { M: 9, S: '2', XL: 'invalid' }, updatedAt: '2026-04-03T08:10:52Z',
    imageUrl: 'data:image/png;base64,YQ==', costPerMeter: 100, notes: 'private' } }
  for (const [user, status] of [[null, 401], [{ role: 'fc', teamRole: 'manager' }, 403], [{ role: 'staff' }, 403]]) {
    const api = route(user, [row])
    assert.equal((await api.GET({})).status, status)
    assert.equal(api.calls.length, 0)
  }
  for (const role of ['admin', 'owner']) {
    const api = route({ role }, [row])
    const response = await api.GET({})
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('cache-control'), 'private, no-store')
    const { items } = await response.json()
    assert.deepEqual(items[0].sizes, [{ size: 'M', quantity: 9 }, { size: 'S', quantity: 2 }])
    assert.equal(items[0].image, row.data.imageUrl)
    assert.equal(items[0].name, 'Old earrings')
    assert.equal('costPerMeter' in items[0], false)
    assert.equal('notes' in items[0], false)
  }
})

test('recovered records are paginated, invalid quantities and unsafe images are not invented', async () => {
  const rows = Array.from({ length: 101 }, (_, index) => ({ id: String(index),
    data: { name: `Product ${index}`, type: 'fabric', currentLength: '', imageUrl: 'javascript:alert(1)' } }))
  const api = route({ role: 'admin' }, rows)
  const { items } = await (await api.GET({})).json()
  assert.equal(items.length, 101)
  assert.deepEqual(api.calls, [[0, 99], [100, 199]])
  assert.equal(items[0].metres, null)
  assert.equal(items[0].image, null)
  assert.equal((await route({ role: 'admin' }, [], { message: 'database failure' }).GET({})).status, 502)
})

test('inventory renders recovered names, images and historical sizes without live stock actions', () => {
  const { LegacyInventoryCard } = load('src/components/LegacyInventoryReview.tsx')
  const html = require('react-dom/server').renderToStaticMarkup(React.createElement(LegacyInventoryCard, { item:
    { id: 'old', name: 'Old earrings', type: 'outfit', sku: 'OLD', updatedAt: '2026-04-03T08:10:52Z',
      metres: null, unit: null, sizes: [{ size: 'M', quantity: 9 }, { size: 'S', quantity: 0 }], image: 'data:image/png;base64,YQ==' },
  }))
  assert.match(html, /Old earrings/)
  assert.match(html, /Historical stock: M: 9/)
  assert.match(html, /data:image\/png;base64/)
  assert.doesNotMatch(html, /<button|Sell|Delete|Restore/)
  const component = readFileSync('src/components/Inventory.tsx', 'utf8')
  assert.match(component, /not current stock counts/)
  assert.match(component, /visibleLegacyItems\.map\(item => <LegacyInventoryCard/)
  const page = readFileSync('src/app/page.tsx', 'utf8')
  assert.match(page, /showLegacyReview=\{\['admin', 'owner'\]\.includes\(userProfile\.role\)\}/)
})

test('recovered products are searchable and do not claim current stock filters', () => {
  const { legacyItemMatches } = load('src/components/LegacyInventoryReview.tsx')
  const item = { name: 'Old earrings', sku: 'JEWEL-OLD', type: 'outfit' }
  assert.equal(legacyItemMatches(item, 'earrings', 'all'), true)
  assert.equal(legacyItemMatches(item, 'jewel-old', 'outfits'), true)
  assert.equal(legacyItemMatches(item, 'cotton', 'all'), false)
  assert.equal(legacyItemMatches(item, '', 'fabrics'), false)
  assert.equal(legacyItemMatches(item, '', 'low'), false)
})

test('admin inventory includes recovered cards in the normal grid and searches them', () => {
  const file = 'src/components/Inventory.tsx'
  const source = readFileSync(file, 'utf8')
  const states = []
  let cursor = 0
  const react = {
    useEffect() {}, useMemo: fn => fn(), useRef: current => ({ current }),
    useState(initial) { const i = cursor++; if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial; return [states[i], value => { states[i] = typeof value === 'function' ? value(states[i]) : value }] },
  }
  const imports = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX).statements
    .filter(ts.isImportDeclaration).map(node => node.moduleSpecifier.text)
  const overrides = Object.fromEntries(imports.filter(name => !['react', 'lucide-react'].includes(name)).map(name => [name, { __esModule: true, default: () => null }]))
  const record = { id: 'legacy', name: 'Old earrings', sku: 'OLD', type: 'outfit', sizes: [], image: null }
  const helpers = load('src/components/LegacyInventoryReview.tsx')
  const Card = () => null
  overrides.react = react
  overrides['@/lib/product-categories'] = appModule('@/lib/product-categories')
  overrides['@/lib/useImageMap'] = { sharedImageCache: new Map(), useImageMap: () => ({}) }
  overrides['./ProductCategorySelect'] = { useProductCategories: () => ({ names: [], error: '' }) }
  overrides['./LegacyInventoryReview'] = { LegacyInventoryCard: Card, legacyItemMatches: helpers.legacyItemMatches,
    useLegacyInventory: enabled => ({ items: enabled ? [record] : null, error: '', retry() {} }) }
  const { default: Inventory } = load(file, overrides)
  const nodes = node => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)]
  const render = enabled => { cursor = 0; return nodes(Inventory({ showLegacyReview: enabled })) }
  assert.equal(render(false).filter(node => node.type === Card).length, 0)
  let tree = render(true)
  assert.equal(tree.filter(node => node.type === Card && node.props.item.name === 'Old earrings').length, 1)
  tree.find(node => node.type === 'input' && node.props.placeholder === 'Search...').props.onChange({ target: { value: 'cotton' } })
  tree = render(true)
  assert.equal(tree.filter(node => node.type === Card).length, 0)
})
