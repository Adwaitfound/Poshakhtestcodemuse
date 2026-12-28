import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync, spawn } from 'node:child_process'
import { once } from 'node:events'

const enabled = { skip: !process.env.TEST_DATABASE_URL && 'Requires the isolated test database' }
const migration = readFileSync('supabase/migrations/20261031010000_tailor_replica.sql', 'utf8')
const fixture = migration.replace(/^begin;\s*/i, '').replace(/commit;\s*$/i, '')
const sql = input => execFileSync('psql', [process.env.TEST_DATABASE_URL, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'], {
  input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 32 * 1024 * 1024,
}).trim()
const json = value => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`
const uid = n => `31000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const op = (collection, id, kind, data) => ({ collection, id, kind, ...(data === undefined ? {} : { data }) })
const production = (extra = {}) => ({ type: 'production', date: '2026-10-30', tailor: 'Tailor A', product: 'Blue Dress', workType: 'Cut',
  platform: 'Shopify / Website', orderNumber: '', sizes: { M: 3 }, pieceRate: 20, totalPieces: 3, amount: 60, qcStatus: 'pending', ...extra })
const task = (extra = {}) => ({ product: 'Blue Dress', size: 'M', quantity: 3, pieceRate: 120, status: 'pending', workType: 'Stitch',
  priority: '3', assignee: 'Any', platform: 'Shopify / Website', orderNumber: '', ...extra })
const payload = (n, revision, operations) => ({ action: 'commit', requestId: uid(n), expectedRevision: revision, operations })
const commit = (n, revision, operations) => `select public.tailor_replica_commit(${json(payload(n, revision, operations))},'Trusted admin');`
const seed = () => commit(1, 0, [op('ledger', 'cut', 'set', production()), op('priority_tasks', 'stitch', 'set', task())])
const run = statement => sql(`begin; ${fixture} ${statement} rollback;`)
const result = output => JSON.parse(output.split('\n').filter(line => line.startsWith('{')).at(-1))
function fails(statement, pattern) { assert.throws(() => run(statement), error => pattern.test(error.stderr || error.message)) }

test('replica migration is independent, repeatable and returns a consistent empty snapshot', enabled, () => {
  const snapshot = result(run(`${fixture} select public.tailor_replica_snapshot();`))
  assert.deepEqual(snapshot, { revision: 0, ledger: [], tasks: [], setup: { tailors: [], products: [] } })
})
test('Cut logging and default-120 Stitch assignment are one atomic revision, with no stock effects', enabled, () => {
  const snapshot = result(run(`
    create table if not exists fabrics(id text primary key,qty integer);
    create table if not exists tailor_floor_documents(id text primary key,data jsonb);
    create table if not exists production_tasks(id text primary key,data jsonb);
    create table replica_sentinels as select
      (select coalesce(jsonb_agg(to_jsonb(t)),'[]') from fabrics t) fabrics,
      (select coalesce(jsonb_agg(to_jsonb(t)),'[]') from tailor_floor_documents t) archived,
      (select coalesce(jsonb_agg(to_jsonb(t)),'[]') from production_tasks t) production;
    ${seed()}
    do $$ begin
      if (select fabrics from replica_sentinels) <> (select coalesce(jsonb_agg(to_jsonb(t)),'[]') from fabrics t) or
        (select archived from replica_sentinels) <> (select coalesce(jsonb_agg(to_jsonb(t)),'[]') from tailor_floor_documents t) or
        (select production from replica_sentinels) <> (select coalesce(jsonb_agg(to_jsonb(t)),'[]') from production_tasks t) then raise exception 'Unrelated data was modified'; end if;
    end $$;
    select public.tailor_replica_snapshot();
  `))
  assert.equal(snapshot.revision, 1)
  assert.equal(snapshot.ledger[0].qcStatus, 'pending')
  assert.equal(snapshot.tasks[0].pieceRate, 120)
  assert.equal(snapshot.tasks[0].quantity, 3)
})
test('set/update/delete config and payments match document semantics', enabled, () => {
  const snapshot = result(run(`
    ${commit(1, 0, [op('config', 'setup', 'set', { tailors: ['Tailor A'], products: [{ name: 'Blue Dress', image: 'https://example.com/blue.jpg' }] }),
      op('ledger', 'payment', 'set', { type: 'payment', date: '2026-10-30', tailor: 'Tailor A', amount: 100, note: 'Advance' })])}
    ${commit(2, 1, [op('ledger', 'payment', 'update', { amount: 120 }), op('config', 'setup', 'update', { tailors: ['Tailor A', 'Tailor B'] })])}
    ${commit(3, 2, [op('ledger', 'payment', 'delete')])}
  `))
  assert.equal(snapshot.revision, 3)
  assert.deepEqual(snapshot.ledger, [])
  assert.deepEqual(snapshot.setup.tailors, ['Tailor A', 'Tailor B'])
  assert.equal(snapshot.setup.products[0].name, 'Blue Dress')
})
test('QC pending/approved/rejected preserves amounts and can be changed without stock actions', enabled, () => {
  const snapshot = result(run(`
    ${seed()}
    ${commit(2, 1, [op('ledger', 'cut', 'update', { qcStatus: 'rejected' })])}
    ${commit(3, 2, [op('ledger', 'cut', 'update', { qcStatus: 'approved' })])}
  `))
  assert.equal(snapshot.ledger[0].amount, 60)
  assert.equal(snapshot.ledger[0].qcStatus, 'approved')
  assert.equal(snapshot.tasks[0].quantity, 3)
})
test('JPEG QC photos and PNG cycle signatures with explicit payment dates and periods survive persistence', enabled, () => {
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII='
  const jpeg = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0xff, 0xd9]).toString('base64')}`
  const snapshot = result(run(commit(1, 0, [
    op('ledger', 'qc', 'set', production({ workType: 'Stitch', imageUrls: { chest: jpeg, waist: jpeg, hip: png } })),
    op('ledger', 'signed', 'set', { type: 'payment', date: '2026-10-30', tailor: 'Tailor A', amount: 60.15,
      note: 'Cycle Sign-Off (2026-10-15 to 2026-10-30)', periodStart: '2026-10-15', periodEnd: '2026-10-30', signature: png }),
  ])))
  assert.equal(snapshot.ledger.find(item => item.id === 'qc').imageUrls.chest, jpeg)
  assert.equal(snapshot.ledger.find(item => item.id === 'signed').signature, png)
  assert.equal(snapshot.ledger.find(item => item.id === 'signed').periodStart, '2026-10-15')
  assert.equal(snapshot.ledger.find(item => item.id === 'signed').amount, 60.15)
})
test('split/start/drop/change/complete preserve exact source quantities', enabled, () => {
  const snapshot = result(run(`
    ${seed()}
    ${commit(2, 1, [
      op('priority_tasks', 'stitch', 'update', { quantity: 1 }),
      op('priority_tasks', 'live', 'set', task({ quantity: 2, status: 'in_progress', startedBy: 'Tailor A', startedAt: '2026-10-30T12:00:00Z' })),
    ])}
    ${commit(3, 2, [
      op('priority_tasks', 'live', 'update', { quantity: 1 }),
      op('priority_tasks', 'dropped', 'set', task({ quantity: 1, startedBy: null, startedAt: null })),
      op('priority_tasks', 'stitch', 'update', { assignee: 'Tailor B', priority: '1', orderNumber: 'Custom 123', workType: 'Both' }),
    ])}
    ${commit(4, 3, [
      op('priority_tasks', 'live', 'update', { status: 'completed' }),
      op('ledger', 'completed', 'set', production({ sizes: { M: 1 }, totalPieces: 1, pieceRate: 120, amount: 120, workType: 'Stitch' })),
    ])}
  `))
  assert.equal(snapshot.tasks.reduce((sum, item) => sum + item.quantity, 0), 3)
  assert.equal(snapshot.tasks.find(item => item.id === 'live').status, 'completed')
  assert.equal(snapshot.tasks.find(item => item.id === 'dropped').status, 'pending')
  assert.equal(snapshot.tasks.find(item => item.id === 'stitch').assignee, 'Tailor B')
  assert.equal(snapshot.ledger.find(item => item.id === 'completed').qcStatus, 'pending')
})
test('cancellation and per-piece deletion do not create inventory or require ledger corrections', enabled, () => {
  const snapshot = result(run(`
    ${seed()}
    ${commit(2, 1, [
      op('priority_tasks', 'stitch', 'update', { quantity: 2 }),
      op('priority_tasks', 'cancelled-piece', 'set', task({ quantity: 1, status: 'cancelled' })),
    ])}
    ${commit(3, 2, [op('priority_tasks', 'stitch', 'update', { quantity: 0, status: 'cancelled' })])}
  `))
  assert.equal(snapshot.tasks.every(item => item.status === 'cancelled'), true)
  assert.equal(snapshot.ledger.length, 1)
})
test('completing a live Cut subset creates its ledger, completed subset and default-120 Stitch follow-up atomically', enabled, () => {
  const snapshot = result(run(`
    ${seed()}
    ${commit(2, 1, [op('priority_tasks', 'stitch', 'update', { workType: 'Cut', status: 'in_progress', startedBy: 'Tailor A', startedAt: '2026-10-30T12:00:00Z' })])}
    ${commit(3, 2, [
      op('priority_tasks', 'stitch', 'update', { quantity: 1 }),
      op('priority_tasks', 'finished-cut', 'set', task({ quantity: 2, workType: 'Cut', status: 'completed', startedBy: 'Tailor A' })),
      op('ledger', 'live-cut', 'set', production({ sizes: { M: 2 }, totalPieces: 2, amount: 40 })),
      op('priority_tasks', 'follow-up', 'set', task({ quantity: 2 })),
    ])}
  `))
  assert.equal(snapshot.revision, 3)
  assert.equal(snapshot.tasks.find(item => item.id === 'finished-cut').quantity, 2)
  assert.equal(snapshot.tasks.find(item => item.id === 'stitch').quantity, 1)
  assert.equal(snapshot.tasks.find(item => item.id === 'follow-up').pieceRate, 120)
  assert.equal(snapshot.tasks.find(item => item.id === 'follow-up').workType, 'Stitch')
})
test('new Cut logs cannot omit, underfill or change the original Stitch follow-up rate', enabled, () => {
  for (const operations of [
    [op('ledger', 'cut', 'set', production())],
    [op('ledger', 'cut', 'set', production()), op('priority_tasks', 'stitch', 'set', task({ quantity: 2 }))],
    [op('ledger', 'cut', 'set', production()), op('priority_tasks', 'stitch', 'set', task({ pieceRate: 130 }))],
    [op('ledger', 'cut', 'set', production()), op('priority_tasks', 'stitch', 'set', task({ orderNumber: 'Other order' }))],
  ]) fails(commit(1, 0, operations), /TAILOR_REPLICA_INVALID:/)
})
test('same idempotency key replays once and remains safe after later commits', enabled, () => {
  const snapshot = result(run(`
    ${seed()} ${seed()}
    ${commit(2, 1, [op('ledger', 'cut', 'update', { qcStatus: 'approved' })])}
    ${seed()}
    do $$ begin if (select count(*) from public.tailor_replica_requests) <> 2 then raise exception 'Duplicate request'; end if; end $$;
  `))
  assert.equal(snapshot.revision, 2)
  assert.equal(snapshot.ledger.length, 1)
  assert.equal(snapshot.tasks.length, 1)
  assert.equal(snapshot.ledger[0].qcStatus, 'approved')
})
test('reusing a request id for a different payload is rejected', enabled, () => {
  fails(`${seed()} ${commit(1, 1, [op('ledger', 'cut', 'update', { qcStatus: 'approved' })])}`, /TAILOR_REPLICA_REQUEST_REUSED/)
})
test('optimistic revision rejects stale edits before any mutation', enabled, () => {
  fails(`${seed()} ${commit(2, 0, [op('ledger', 'cut', 'delete')])}`, /TAILOR_REPLICA_CONFLICT/)
})
test('invalid batch rolls back all earlier operations, revision and idempotency record', enabled, () => {
  const invalid = payload(2, 1, [op('ledger', 'cut', 'update', { qcStatus: 'approved' }),
    op('priority_tasks', 'stitch', 'update', { quantity: 4 })])
  const snapshot = result(run(`${seed()}
    do $check$ begin
      begin perform public.tailor_replica_commit(${json(invalid)},'Admin'); raise exception 'Expected failure';
      exception when others then if sqlerrm not like 'TAILOR_REPLICA_INVALID:%' then raise; end if; end;
      if (select count(*) from public.tailor_replica_requests) <> 1 then raise exception 'Failed request was persisted'; end if;
    end $check$;
    select public.tailor_replica_snapshot();
  `))
  assert.equal(snapshot.revision, 1)
  assert.equal(snapshot.ledger[0].qcStatus, 'pending')
  assert.equal(snapshot.tasks[0].quantity, 3)
})
test('source quantities cannot increase, split too far, or create unrelated unbacked tasks', enabled, () => {
  for (const operations of [
    [op('priority_tasks', 'stitch', 'update', { quantity: 4 })],
    [op('priority_tasks', 'stitch', 'update', { quantity: 2 }), op('priority_tasks', 'oversplit', 'set', task({ quantity: 2 }))],
    [op('priority_tasks', 'unbacked', 'set', task({ product: 'Uncut Dress' }))],
    [op('priority_tasks', 'stitch', 'update', { size: 'XL' })],
  ]) fails(`${seed()} ${commit(2, 1, operations)}`, /TAILOR_REPLICA_INVALID:/)
})
test('SQL validates full merged documents, not just trusted server payloads', enabled, () => {
  for (const data of [{ amount: -1 }, { pieceRate: '20' }, { totalPieces: 5 }, { sizes: { M: 2.5 } }, { qcStatus: null }, { workType: 'Anything' },
    { imageUrls: { chest: 'data:image/svg+xml;base64,PHN2Zy8+' } }, { imageUrls: { chest: 'data:image/png;base64,YmFk' } }, { date: '2026-02-30' }, { stockDeducted: true }]) {
    fails(`${seed()} ${commit(2, 1, [op('ledger', 'cut', 'update', data)])}`, /TAILOR_REPLICA_INVALID:/)
  }
})
test('SQL protects operation envelope and config types directly', enabled, () => {
  const bad = [
    payload(1, 0, []),
    payload(1, 0, [op('config', 'not-setup', 'set', { tailors: [], products: [] })]),
    payload(1, 0, [op('config', 'setup', 'set', { tailors: [], products: [{ name: 'Dress', image: 'http://example.com/a.jpg' }] })]),
    payload(1, 0, [op('config', 'setup', 'set', { tailors: ['A', 'A'], products: [] })]),
    payload(1, 0, [op('config', 'setup', 'set', { tailors: [], products: [] }), op('config', 'setup', 'delete')]),
    { ...payload(1, 0, [op('ledger', 'missing', 'delete')]), expectedRevision: '0' },
    payload(1, 0, [op('ledger', 'missing', 'update', { qcStatus: 'approved' })]),
    payload(1, 0, [op('ledger', 'missing', 'delete', {})]),
    payload(1, 0, [op('ledger', null, 'delete')]),
  ]
  for (const body of bad) fails(`select public.tailor_replica_commit(${json(body)},'Admin');`, /TAILOR_REPLICA_INVALID:/)
})
test('authenticated/anonymous clients have no direct table or function privileges; service role has only the RPC entrypoints', enabled, () => {
  const output = run(`select jsonb_build_object(
    'anonRead',has_table_privilege('anon','public.tailor_replica_documents','SELECT'),
    'staffWrite',has_table_privilege('authenticated','public.tailor_replica_documents','INSERT'),
    'anonSnapshot',has_function_privilege('anon','public.tailor_replica_snapshot()','EXECUTE'),
    'staffCommit',has_function_privilege('authenticated','public.tailor_replica_commit(jsonb,text)','EXECUTE'),
    'serviceSnapshot',has_function_privilege('service_role','public.tailor_replica_snapshot()','EXECUTE'),
    'serviceCommit',has_function_privilege('service_role','public.tailor_replica_commit(jsonb,text)','EXECUTE'),
    'serviceValidator',has_function_privilege('service_role','public.tailor_replica_validate_document(text,jsonb)','EXECUTE'),
    'rls',(select bool_and(relrowsecurity) from pg_class where oid in ('public.tailor_replica_documents'::regclass,'public.tailor_replica_state'::regclass,'public.tailor_replica_requests'::regclass))
  );`)
  assert.deepEqual(result(output), { anonRead: false, staffWrite: false, anonSnapshot: false, staffCommit: false, serviceSnapshot: true, serviceCommit: true, serviceValidator: false, rls: true })
})
test('simultaneous commits serialize; stale edits fail while identical retries apply only once', enabled, async () => {
  sql(migration)
  const a = payload(91, 0, [op('config', 'setup', 'set', { tailors: ['A'], products: [] })])
  const b = payload(92, 0, [op('config', 'setup', 'set', { tailors: ['B'], products: [] })])
  function child(statement) {
    const process = spawn('psql', [globalThis.process.env.TEST_DATABASE_URL, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1'], { stdio: ['pipe', 'pipe', 'pipe'] })
    let output = ''
    let errors = ''
    process.stdout.on('data', chunk => { output += chunk })
    process.stderr.on('data', chunk => { errors += chunk })
    const done = once(process, 'exit').then(([code]) => ({ code, output, errors }))
    process.stdin.end(statement)
    return done
  }
  try {
    const outcomes = await Promise.all([
      child(`begin; select public.tailor_replica_commit(${json(a)},'Admin A'); select pg_sleep(0.15); commit;`),
      child(`begin; select public.tailor_replica_commit(${json(b)},'Admin B'); commit;`),
    ])
    assert.equal(outcomes.filter(item => item.code === 0).length, 1)
    assert.match(outcomes.find(item => item.code !== 0).errors, /TAILOR_REPLICA_CONFLICT/)
    const snapshot = JSON.parse(sql('select public.tailor_replica_snapshot();'))
    assert.equal(snapshot.revision, 1)
    assert.equal(Number(sql('select count(*) from public.tailor_replica_requests;')), 1)
    sql('truncate public.tailor_replica_documents,public.tailor_replica_requests; update public.tailor_replica_state set revision=0;')
    const retries = await Promise.all([
      child(`begin; select public.tailor_replica_commit(${json(a)},'Admin A'); select pg_sleep(0.15); commit;`),
      child(`begin; select public.tailor_replica_commit(${json(a)},'Admin A'); commit;`),
    ])
    assert.equal(retries.every(item => item.code === 0), true)
    assert.equal(JSON.parse(sql('select public.tailor_replica_snapshot();')).revision, 1)
    assert.equal(Number(sql('select count(*) from public.tailor_replica_requests;')), 1)
  } finally {
    sql('truncate public.tailor_replica_documents,public.tailor_replica_requests; update public.tailor_replica_state set revision=0;')
  }
})
