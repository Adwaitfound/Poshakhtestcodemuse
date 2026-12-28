import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://test.supabase.co'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only'
function load(path, user, failure, active = true) {
  const calls = []
  const dependencies = {
    'next/server': { NextResponse: { json: (body, options) => Response.json(body, options) } },
    '../access': { getTailorFloorUser: () => user, requireSameOrigin: () => null },
    '@/lib/team-auth': { activeTeamSession: async (_, session) => {
      assert.equal(session.role, 'fc')
      return active ? { session } : { session: null, error: 'Sign in again' }
    } },
    '@supabase/supabase-js': { createClient: () => ({ rpc: async (name, parameters) => {
      calls.push({ name, parameters }); return { data: { started: true }, error: failure }
    } }) },
  }
  const module = { exports: {} }
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  new Function('require','module','exports','fetch',code)(name => dependencies[name] || appModule(name) || require(name),module,module.exports,async (url, options) => {
    calls.push({ url, parameters: options.body ? JSON.parse(options.body) : null })
    if (options.method !== 'POST') return Response.json([])
    return failure ? Response.json(failure,{status:400}) : Response.json({ id:'ledger',qcStatus:'approved' })
  })
  return { ...module.exports, calls }
}
const request = (method, body) => {
  const value = new Request('https://poshakh.example/api/test',{ method, headers:{'content-type':'application/json'},body:JSON.stringify(body) })
  value.nextUrl = new URL(value.url)
  return value
}
const floorPath = 'src/app/api/readymade/tailor/floor-data/route.ts'
const inventoryPath = 'src/app/api/readymade/tailor/inventory/route.ts'
test('QC approval calls the independent transactional writer with trusted actor and a patch', async () => {
  const api = load(floorPath,{name:'Admin',role:'admin'})
  const result = await api.PATCH(request('PATCH',{ collection:'ledger',documentId:'ledger',updates:{qcStatus:'approved',floorDeliveredAt:'spoof'} }))
  assert.equal(result.status,200)
  assert.match(api.calls[0].url,/rpc\/tailor_write_task_document$/)
  assert.deepEqual(api.calls[0].parameters,{p_collection:'ledger',p_id:'ledger',p_data:{qcStatus:'approved'},p_patch:true,p_actor:'Admin'})
})
test('staff cannot approve ledger receipts and missing task migration fails explicitly', async () => {
  const staff = load(floorPath,{name:'Tailor',role:'staff'})
  assert.equal((await staff.PATCH(request('PATCH',{collection:'ledger',documentId:'entry',updates:{qcStatus:'approved'}}))).status,403)
  assert.equal(staff.calls.length,0)
  const missing = load(floorPath,{name:'Admin',role:'admin'},{code:'PGRST202'})
  const result = await missing.POST(request('POST',{collection:'ledger',documentId:'entry',data:{type:'production'}}))
  assert.equal(result.status,503)
  assert.match((await result.json()).error,/20261031060000/)
})
test('staff starts tasks through the independent RPC without fabric groups or costing links', async () => {
  const api = load(inventoryPath,{name:'Tailor A',role:'staff'})
  const body = {action:'start-task-work',requestId:'60000000-0000-4000-8000-000000000001',tailor:'Tailor A',selections:[{taskId:'task',quantity:2}]}
  assert.equal((await api.POST(request('POST',body))).status,200)
  assert.equal(api.calls[0].name,'tailor_start_task_work')
  assert.deepEqual(api.calls[0].parameters,{p_request_id:body.requestId,p_selections:body.selections,p_tailor:'Tailor A',p_actor:'Tailor A',p_role:'staff'})
  const invalid = load(inventoryPath,{name:'Tailor A',role:'staff'})
  assert.equal((await invalid.POST(request('POST',{...body,selections:[{taskId:'task',quantity:1.5}]}))).status,400)
  assert.equal(invalid.calls.length,0)
})
test('Tailor Floor manager can start work, manage tasks and approve production', async () => {
  const user = { name: 'Manager', role: 'admin', teamRole: 'manager', storeId: 'br', teamMemberId: 'manager-id' }
  const body = { action: 'start-task-work', requestId: '60000000-0000-4000-8000-000000000001', tailor: 'Tailor A', selections: [{ taskId: 'task', quantity: 2 }] }
  const api = load(inventoryPath, user)
  assert.equal((await api.POST(request('POST', body))).status, 200)
  assert.equal(api.calls[0].parameters.p_role, 'admin')
  assert.equal(api.calls[0].parameters.p_actor, user.name)
  assert.equal(api.calls[0].parameters.p_tailor, 'Tailor A')
  const managed = load(inventoryPath, user)
  assert.equal((await managed.POST(request('POST', { action: 'manage-task', taskId: 'task', taskAction: 'delete' }))).status, 200)
  assert.equal(managed.calls[0].parameters.p_actor, user.name)
  const floor = load(floorPath, user)
  assert.equal((await floor.PATCH(request('PATCH', { collection: 'ledger', documentId: 'ledger', updates: { qcStatus: 'approved' } }))).status, 200)
  assert.equal(floor.calls[0].parameters.p_actor, user.name)
})
test('both tailor surfaces offer BR/FC and Custom size without task-production conversion or material dialogs', () => {
  for (const file of ['TailorFloorDashboard.tsx','TailorFloorStaff.tsx']) {
    const source = readFileSync(`src/components/readymade/${file}`,'utf8')
    for (const label of ['"BR"','"FC"','"Custom size"']) assert.ok(source.includes(label),`${file}: ${label}`)
    assert.doesNotMatch(source,/<TailorMaterialFields|<StartLiveDialog|Plan batch & cost|Plan selected pieces with costing|sourceTask=/)
    assert.match(source,/startTaskWork/)
  }
})

function handler(file, name, context) {
  const source = readFileSync(`src/components/readymade/${file}`, 'utf8')
  const tree = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let initializer
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(tree) === name) initializer = node.initializer.getText(tree)
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) initializer = node.getText(tree)
    ts.forEachChild(node, visit)
  }
  visit(tree)
  assert.ok(initializer, name)
  const module = { exports: {} }
  const code = ts.transpileModule(`export const run = ${initializer}`, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  new Function('require', ...Object.keys(context), 'module', 'exports', code)(require, ...Object.values(context), module, module.exports)
  return module.exports.run
}

test('queued task creation and editing persist the agreed rate, including zero', async () => {
  for (const editingTask of [null, { id: 'existing' }]) {
    for (const pieceRate of [175.5, 0]) {
      const writes = []
      const taskForm = { product: 'Outfit', size: 'M', quantity: 2, workType: 'Both', pieceRate, platform: 'BR', assignee: 'Tailor', priority: '3', orderNumber: '' }
      const run = handler('TailorFloorDashboard.tsx', 'handleAssignTask', {
        taskForm, editingTask, linkedTaskEdit: false, userName: 'Admin',
        selectedTaskProduct: { id: 'product' }, formatProductName: value => value,
        createTask: async data => writes.push(data),
        manageTask: async (_task, _action, data) => writes.push(data),
        setSaving() {}, setTaskForm() {}, setEditingTask() {}, refresh() {},
        tell: message => assert.ok(/assigned|updated/.test(message), message),
      })
      await run({ preventDefault() {} })
      assert.equal(writes.length, 1)
      assert.equal(writes[0].product, 'Outfit')
      assert.equal(writes[0].productId, 'product')
      assert.equal(writes[0].pieceRate, pieceRate)
    }
  }
})

test('invalid task rates fail explicitly without saving and edits preserve zero rates', async () => {
  for (const pieceRate of [-1, NaN, Infinity]) {
    const notices = []
    const run = handler('TailorFloorDashboard.tsx', 'handleAssignTask', {
      taskForm: { product: 'Outfit', size: 'M', quantity: 1, pieceRate },
      tell: message => notices.push(message),
      setSaving: () => assert.fail('Invalid rate must not start saving'),
    })
    await run({ preventDefault() {} })
    assert.match(notices[0], /valid non-negative tailor rate/)
  }
  let form
  handler('TailorFloorDashboard.tsx', 'beginTaskEdit', {
    setEditingTask() {}, setTaskForm: value => { form = value },
    formatProductName: value => value, normalizeWorkType: value => value || 'Both',
    PLATFORMS: ['Online'], taskEditor: { current: null },
  })({ id: 'zero', product: 'Outfit', pieceRate: 0, workType: 'Both' })
  assert.equal(form.pieceRate, 0)
})

test('admin and staff live submission split otherwise identical work by rate and preserve zero', async () => {
  const pieces = [175.5, 0, 175.5].map((pieceRate, index) => ({
    id: `task-${index}`, subId: `piece-${index}`, pieceId: `piece-${index}`,
    productId: 'product', product: 'Outfit', platform: 'BR', orderNumber: '',
    workType: 'Both', startedBy: 'Tailor', size: 'M', pieceRate,
  }))
  for (const staff of [false, true]) {
    const entries = []
    const notices = []
    const context = {
      setSaving() {}, setPhotos() {}, setLivePhotos() {}, setSelected() {}, setSelectedPieces() {},
      setQcTailor() {}, setQcOpen() {}, setTasks() {}, refresh() {},
      setNotice: message => notices.push(message), tell: message => notices.push(message),
      firstProductionStart: () => null, today: () => '2026-10-31',
      liveSubmissionId: async group => group.map(piece => piece.id).join(','),
      normalizeWorkType: value => value || 'Both',
      formatProductName: value => value, productName: value => value,
      PLATFORMS: ['Online'], channels: ['Online'], tailor: 'Tailor',
      liveGroups: { Tailor: pieces }, liveTasks: pieces, piecesFor: piece => [piece],
      selectedPieces: new Set(pieces.map(piece => piece.subId)),
      selected: new Set(pieces.map(piece => piece.pieceId)),
      livePhotos: { chest: 'photo', waist: 'photo', hip: 'photo' },
      photos: { chest: 'photo', waist: 'photo', hip: 'photo' },
      emptyPhotos: () => ({}), isActiveTask: () => true,
      request: async () => ({ documents: { priority_tasks: [] } }),
      saveDocument: async (_collection, entry) => entries.push(entry),
      postLedger: async entry => entries.push(entry),
    }
    await handler(staff ? 'TailorFloorStaff.tsx' : 'TailorFloorDashboard.tsx', staff ? 'submitLive' : 'handleSubmitLive', context)('Tailor')
    assert.deepEqual(notices, ['Production submitted for QC.'])
    assert.deepEqual(entries.map(entry => [entry.pieceRate, entry.totalPieces, entry.amount]), [[175.5, 2, 351], [0, 1, 0]])
    assert.deepEqual(entries.map(entry => entry.sourceTasks.length), [2, 1])
  }
})

test('task rate field is labeled and ledger action menus are not clipped by their cards', () => {
  const source = readFileSync('src/components/readymade/TailorFloorDashboard.tsx', 'utf8')
  assert.match(source, /aria-label="Task tailor rate per piece"/)
  assert.match(source, /value=\{Number\.isNaN\(taskForm\.pieceRate\) \? "" : taskForm\.pieceRate\}/)
  assert.match(source, /className=\{`overflow-visible p-0/)
  assert.doesNotMatch(source, /className=\{`overflow-hidden p-0/)
})

test('live QC preserves exact source-task names and legacy identity fields instead of cleaned display names', async () => {
  for (const staff of [false, true]) {
    const entries = [], notices = []
    const names = ['  Peacock Pichwai Top - Sleeveless, ', 'Peacock Pichwai Top - Sleeveless', 'Peacock Pichwai Top\t[https://example.com/photo.jpg']
    const pieces = names.map((product_name, index) => ({
      id: `legacy-${index}`, subId: `piece-${index}`, pieceId: `piece-${index}`,
      product_name, product_id: 'outfit', order_number: 'ORDER-123',
      platform: 'Shopify / Website', workType: 'Both', startedBy: 'Tailor', size: 'M', pieceRate: 250,
    }))
    const displayName = () => { throw new Error('Display formatting must not change QC source identity') }
    const context = {
      setSaving() {}, setPhotos() {}, setLivePhotos() {}, setSelected() {}, setSelectedPieces() {},
      setQcTailor() {}, setQcOpen() {}, setTasks() {}, refresh() {},
      setNotice: value => notices.push(value), tell: value => notices.push(value),
      firstProductionStart: () => null, today: () => '2026-11-05',
      liveSubmissionId: async group => group.map(piece => piece.id).join(','),
      normalizeWorkType: value => value || 'Both', formatProductName: displayName, productName: displayName,
      PLATFORMS: ['Shopify / Website'], channels: ['Shopify / Website'], tailor: 'Tailor',
      liveGroups: { Tailor: pieces }, liveTasks: pieces, piecesFor: piece => [piece],
      selectedPieces: new Set(pieces.map(piece => piece.subId)), selected: new Set(pieces.map(piece => piece.pieceId)),
      livePhotos: { chest: 'photo', waist: 'photo', hip: 'photo' }, photos: { chest: 'photo', waist: 'photo', hip: 'photo' },
      emptyPhotos: () => ({}), isActiveTask: () => true, request: async () => ({ documents: { priority_tasks: [] } }),
      saveDocument: async (_collection, entry) => entries.push(entry), postLedger: async entry => entries.push(entry),
    }
    await handler(staff ? 'TailorFloorStaff.tsx' : 'TailorFloorDashboard.tsx', staff ? 'submitLive' : 'handleSubmitLive', context)('Tailor')
    assert.deepEqual(notices, ['Production submitted for QC.'])
    assert.deepEqual(entries.map(entry => entry.product), names)
    for (const [index, entry] of entries.entries()) {
      assert.equal(entry.productId, 'outfit')
      assert.equal(entry.orderNumber, 'ORDER-123')
      assert.deepEqual(entry.sourceTasks, [{ taskId: pieces[index].id, quantity: 1 }])
    }
  }
})

test('ledger replacement photos keep gallery separate and use live camera capture for admin and staff', () => {
  const QCPhotoCapture = () => null
  const nodes = node => !node || typeof node !== 'object' ? [] : Array.isArray(node)
    ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)]
  for (const staff of [false, true]) {
    const changes = []
    const component = handler(staff ? 'TailorFloorStaff.tsx' : 'TailorFloorDashboard.tsx', staff ? 'PhotosInput' : 'PhotoFields', {
      QCPhotoCapture, ImageIcon: () => null, Trash2: () => null, photoData() {}, compressImage() {},
    })

    const photos = { chest: '', waist: 'existing-waist', hip: 'existing-hip' }
    const tree = nodes(component({ photos, value: photos, workType: 'Both', onChange: (...args) => changes.push(args) }))
    const camera = tree.filter(node => node.type === QCPhotoCapture)
    assert.equal(camera.length, 1)
    assert.equal(camera[0].props.label, 'chest')
    camera[0].props.onCapture('new-camera-photo')
    assert.deepEqual(changes, [['chest', 'new-camera-photo']])
    const files = tree.filter(node => node.type === 'input' && node.props.type === 'file')
    assert.equal(files.length, 1)
    assert.equal(files[0].props.capture, undefined, 'only the separate gallery input opens files')
    const cut = nodes(component({ photos: { chest: '', waist: '', hip: '' }, value: { chest: '', waist: '', hip: '' }, workType: 'Cut', cameraOnly: true, onChange() {} }))
    assert.equal(cut.filter(node => node.type === QCPhotoCapture).length, 1)
    assert.equal(cut.find(node => node.type === QCPhotoCapture).props.label, 'fabric proof')
    assert.equal(cut.filter(node => node.type === 'input').length, 0)
  }
})

test('confirmed ledger approvals update only the saved entry and refresh without unloading history', async context => {
  const previous = globalThis.window
  context.after(() => { if (previous === undefined) delete globalThis.window; else globalThis.window = previous })
  globalThis.window = { confirm: () => true }
  let entries = [{ id: 'one', qcStatus: 'pending' }, { id: 'two', qcStatus: 'pending' }]
  let revision = 0, notifications = 0
  const refresh = handler('TailorFloorDashboard.tsx', 'refresh', {
    setLedgerLoaded() { throw new Error('Ledger history must remain mounted') },
    setRefreshTick(update) { revision = update(revision) },
    notifyTailorFloorChanged() { notifications++ },
  })
  const approve = handler('TailorFloorDashboard.tsx', 'approveEntry', {
    setSaving() {}, setApprovalProductId() {}, setApprovalFailure() {},
    patchDocument: async () => {}, tell() {}, refresh,
    setEntries(update) { entries = update(entries) },
  })
  await approve(entries[0], 'approved')
  assert.deepEqual(entries, [{ id: 'one', qcStatus: 'approved' }, { id: 'two', qcStatus: 'pending' }])
  assert.equal(revision, 1)
  assert.equal(notifications, 1)
})

test('QC approval failures stay attached to the ledger entry instead of disappearing in a timed notice', async () => {
      const failure = [], requests = []
      const before = globalThis.window
      globalThis.window = { confirm: () => true }
      try {
        const approve = handler('TailorFloorDashboard.tsx', 'approveEntry', {
          setSaving() {}, setApprovalProductId() {}, setApprovalFailure: value => failure.push(value),
          patchDocument: async (...args) => { requests.push(args); throw new Error('Match this task to a unique Online Readymade outfit before approval') },
          tell: () => { throw new Error('Approval failure must be persistent, not a timed toast') }, refresh() {},
        })
        await approve({ id: 'unlinked', platform: 'Shopify / Website', workType: 'Both', taskStockWorkflow: 2, totalPieces: 1 }, 'approved')
        assert.deepEqual(requests, [['ledger', 'unlinked', { qcStatus: 'approved' }]])
        assert.deepEqual(failure.at(-1), { id: 'unlinked', message: 'Match this task to a unique Online Readymade outfit before approval' })
      } finally {
        if (before === undefined) delete globalThis.window
        else globalThis.window = before
      }
    })

    test('explicit QC outfit linking uses its exact saved ID and name, is separate from approval and rejects invalid choices', async () => {
      const requests = [], failure = [], notices = []
      const inventoryCatalog = [
        { id: 'outfit', name: 'Exact raw inventory name, ', type: 'outfit' },
        { id: 'fabric', name: 'Fabric', type: 'fabric' },
      ]
      for (const approvalProductId of ['fabric', 'missing', 'outfit']) {
        await handler('TailorFloorDashboard.tsx', 'matchApprovalProduct', {
          approvalProductId, inventoryCatalog, isInventoryRecord: value => Boolean(value) && typeof value === 'object',
          setApprovalFailure: value => failure.push(value), setSaving() {}, setApprovalProductId() {}, refresh() {},
          patchDocument: async (...args) => requests.push(args), tell: value => notices.push(value),
        })({ id: 'unlinked' })
      }
      assert.equal(failure.filter(Boolean).length, 2)
      assert.deepEqual(requests, [['ledger', 'unlinked', { productId: 'outfit', product: 'Exact raw inventory name, ' }]])
      assert.match(notices[0], /then approve QC.*No stock has been added/)
      const source = readFileSync('src/components/readymade/TailorFloorDashboard.tsx', 'utf8')
      assert.match(source, /approvalFailure\?\.id === entry\.id && <div role="alert"/)
      assert.match(source, /Link outfit without approving/)
    })
test('admin ledger corrections and Delete use audited RPCs, while staff cannot correct or void entries', async () => {
  const api=load(floorPath,{name:'Admin',role:'admin'})
  assert.equal((await api.PATCH(request('PATCH',{collection:'ledger',documentId:'entry',updates:{pieceRate:175}}))).status,200)
  assert.match(api.calls[0].url,/rpc\/tailor_correct_ledger_entry$/)
  assert.deepEqual(api.calls[0].parameters,{p_id:'entry',p_updates:{pieceRate:175},p_actor:'Admin'})
  const deletion=new Request('https://poshakh.example/api/test?collection=ledger&documentId=entry',{method:'DELETE'})
  deletion.nextUrl=new URL(deletion.url)
  assert.equal((await api.DELETE(deletion)).status,200)
  assert.match(api.calls[1].url,/rpc\/tailor_void_ledger_entry$/)
  assert.deepEqual(api.calls[1].parameters,{p_id:'entry',p_actor:'Admin'})
  const staff=load(floorPath,{name:'Tailor',role:'staff'})
  assert.equal((await staff.PATCH(request('PATCH',{collection:'ledger',documentId:'entry',updates:{pieceRate:175}}))).status,403)
  assert.equal((await staff.DELETE(deletion)).status,403)
  assert.equal(staff.calls.length,0)
})
test('pending entries unlock details while approved stock locks details and allows separate rate correction', async () => {
  const locked=handler('TailorFloorDashboard.tsx','hasLockedProductionDetails',{})
  assert.equal(locked({type:'production',taskStockWorkflow:2,qcStatus:'pending'}),false)
  assert.equal(locked({type:'production',taskStockWorkflow:2,qcStatus:'approved',taskStockReceived:true}),true)
  const source=readFileSync('src/components/readymade/TailorFloorDashboard.tsx','utf8')
  assert.match(source,/aria-label="Correct tailor rate per piece"/)
  assert.match(source,/Work was not returned to Live/)
  const base={id:'entry',type:'production',taskStockWorkflow:2,qcStatus:'pending',pieceRate:250}
  for(const approved of [false,true]){
    const writes=[]
    const previous={...base,qcStatus:approved?'approved':'pending',taskStockReceived:approved}
    await handler('TailorFloorDashboard.tsx','handleBatchSubmit',{
      batchForm:{tailor:'Tailor',product:'New custom work',platform:'BR',orderNumber:'',date:'2026-10-31',sizes:{M:2},pieceRate:175,workType:'Both'},
      batchPhotos:{chest:'photo',waist:'photo',hip:'photo'},entries:[previous],editingEntryId:'entry',
      selectedBatchProduct:undefined,hasLockedProductionDetails:locked,formatProductName:v=>v,
      patchDocument:async (_collection,id,data)=>writes.push({id,data}),setSaving(){},setEditingEntryId(){},
      setBatchSubmissionId(){},setBatchPhotos(){},setBatchForm(){},createUuid:()=> 'new',today:()=> '2026-10-31',
      tell:message=>assert.match(message,/updated/),refresh(){},isAdmin:true,setActiveTab(){},
    })({preventDefault(){}})
    assert.equal(writes[0].data.pieceRate,175)
    if(approved) assert.deepEqual(Object.keys(writes[0].data).sort(),['date','imageUrls','pieceRate'])
    else{
      assert.equal(writes[0].data.product,'New custom work')
      assert.equal(writes[0].data.productId,null)
      assert.equal(writes[0].data.amount,350)
    }
  }
})
test('active ledger lists exclude voided entries while exact audit reads remain available', async () => {
  const api=load(floorPath,{name:'Admin',role:'admin'})
  for(const suffix of ['?collection=ledger','?collection=ledger&documentId=voided']){
    const request=new Request('https://poshakh.example/api/test'+suffix)
    request.nextUrl=new URL(request.url)
    assert.equal((await api.GET(request)).status,200)
  }
  assert.equal(new URL(api.calls[0].url).searchParams.get('data->>voidedAt'),'is.null')
  assert.equal(new URL(api.calls[1].url).searchParams.has('data->>voidedAt'),false)
})
