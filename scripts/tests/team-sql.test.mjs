import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { reset, sql } from './tailor-db.mjs'
import { appModule } from './app-module.mjs'

const json = data => `'${JSON.stringify(data).replaceAll("'", "''")}'::jsonb`
beforeEach(() => { reset(); sql('truncate offline_discount_offers; delete from offline_team_members;') })
function quote(order, selection = {}, role = 'admin') {
  return JSON.parse(sql(`select offline_discount_quote(${json({ storeId: 'br', totalBill: 4000, items: [], phone: '', ...order })},${json(selection)},'${role}');`))
}
const manual = (kind, value) => ({ manual: { kind, value, reason: 'Regular customer' } })
const approved = (kind, value) => ({ ...manual(kind, value), managerApproval: { by: 'Mona' } })

test('customer name corrections persist and refresh linked bills without changing orders, payments or stock', async () => {
  const id = '00000000-0000-4000-8000-000000000085'
  const savedOrder = { customerId: id, customerName: 'Original name', storeId: 'br', totalBill: 500, advancePaid: 100, checkoutRevision: 1, items: [] }
  sql(`insert into offline_customers(id,data) values('${id}',${json({ name: 'Original name', storeTags: ['br'], profileRevision: 1 })});
    insert into offline_orders(id,data) values('name-bill',${json(savedOrder)});`)
  const before = sql("select data from offline_orders where id='name-bill'")
  const client = { from(table) {
    assert.equal(table, 'offline_customers')
    return { select: () => ({ in: async (_, ids) => ({
      data: JSON.parse(sql(`select coalesce(jsonb_agg(jsonb_build_object('id',id,'name',data->>'name','profileRevision',data->>'profileRevision')),'[]'::jsonb)
        from offline_customers where id in (${ids.map(value => `'${value.replaceAll("'", "''")}'`).join(',')});`)),
      error: null,
    }) }) }
  } }
  const { loadCurrentCustomerNames, withCurrentCustomerNames } = appModule('@/lib/offline-customer-names')
  assert.equal(withCurrentCustomerNames([savedOrder], await loadCurrentCustomerNames(client, [savedOrder]))[0].customerName, 'Original name')
  const request = { action: 'update', customerId: id, requestId: '00000000-0000-4000-8000-000000000086', expectedRevision: 1, updates: { name: 'Corrected name' } }
  sql(`select manage_offline_customer(${json(request)},'Test owner','owner');`)
  const [display] = withCurrentCustomerNames([savedOrder], await loadCurrentCustomerNames(client, [savedOrder]))
  assert.equal(appModule('@/lib/offline-bill').orderReceipt(display).customerName, 'Corrected name')
  assert.equal(display.customerNameProfile.revision, 2)
  assert.equal(sql("select data from offline_orders where id='name-bill'"), before)
  assert.equal(sql('select count(*) from inventory_units'), '0')
  assert.equal(sql('select count(*) from bank_transactions'), '0')
})

test('admin manual discounts are unchanged by the manager cap', () => {
  assert.equal(quote({ totalBill: 20000 }, manual('fixed', 5000)).manualAmount, 5000)
})

test('manager manual discount is allowed up to the lower of 25% and Rs 2,000', () => {
  assert.equal(quote({}, approved('percent', 25), 'fc').manualAmount, 1000)
  assert.equal(quote({ totalBill: 20000 }, approved('fixed', 2000), 'fc').manualAmount, 2000)
  assert.throws(() => quote({}, approved('percent', 26), 'fc'), /limited to 25%/)
  assert.throws(() => quote({ totalBill: 20000 }, approved('fixed', 2001), 'fc'), /Rs 2,000/)
  assert.throws(() => quote({ totalBill: 20000 }, approved('percent', 11), 'fc'), /limited/)
})

test('manual discounts still require server-attested approval', () => {
  assert.throws(() => quote({}, manual('fixed', 100), 'fc'), /Only owners/)
  const plain = quote({}, { managerApproval: { by: 'x' } }, 'fc')
  assert.equal(Number(plain.manualAmount || 0), 0)
  assert.equal(Number(quote({}, { ...approved('fixed', 100), manual: null }, 'fc').manualAmount || 0), 0)
})

test('employees share the manager cap after offers and still require a reason', () => {
  sql(`insert into offline_discount_offers(data) values('{"name":"Save","code":"SAVE","kind":"percent","value":10,"active":true,"audience":"all","storeIds":["br"]}');`)
  for (const role of ['fc', 'staff', 'employee']) {
    const result = quote({}, { ...approved('percent', 25), code: 'SAVE' }, role)
    assert.equal(result.offerAmount, 400)
    assert.equal(result.manualAmount, 900)
    assert.equal(result.total, 2700)
    assert.throws(() => quote({}, { ...approved('fixed', 901), code: 'SAVE' }, role), /limited/)
    assert.throws(() => quote({}, manual('fixed', 100), role), /Only owners/)
    assert.throws(() => quote({}, { ...approved('fixed', 100), manual: { kind: 'fixed', value: 100, reason: '' } }, role), /reason/)
    assert.throws(() => quote({ totalBill: 20000 }, approved('fixed', 2001), role), /limited/)
  }
  for (const fn of ['offline_discount_quote', 'offline_discount_quote_role_base']) {
    assert.equal(sql(`select has_function_privilege('anon','public.${fn}(jsonb,jsonb,text)','execute') or has_function_privilege('authenticated','public.${fn}(jsonb,jsonb,text)','execute');`), 'f')
  }
})

test('employee barcode orders persist bounded discounts and reasons without duplicate stock deductions', () => {
  const product = '00000000-0000-4000-8000-000000000082'
  const id = '00000000-0000-4000-8000-000000000081'
  for (const role of ['fc', 'staff', 'employee']) {
    reset(); sql('truncate offline_discount_offers;')
    sql(`insert into product_types(name) values('Kurta') on conflict do nothing;
      insert into fc_fabrics(id,store_id,data) values('${product}','br','{"name":"Kurta","itemType":"Kurta","quantity":6,"sellingPrice":200,"stockBreakdown":{"M":6}}');
      insert into inventory_units(barcode,unit_type,product_id,item_name,size,current_quantity,location_type)
        select 'EMP-'||n,'outfit','${product}','Kurta','M',1,'br' from generate_series(1,6) n;
      insert into offline_discount_offers(data) values('{"name":"Save","code":"SAVE","kind":"percent","value":10,"active":true,"audience":"all","storeIds":["br"]}');`)
    const selection = { code: 'SAVE', ...approved('percent', 25) }
    const items = [{ stockId: `fc_fab:${product}`, price: 1, size: 'M', qty: 3, barcodes: ['EMP-1', 'EMP-2', 'EMP-3'] }]
    const sell = () => JSON.parse(sql(`select sell_offline_discounted('${id}','br','Buyer','8484820051',${json(items)},null,'UPI','Employee',null,${json(selection)},'${role}');`))
    const bill = sell()
    assert.equal(bill.subtotal, 600)
    assert.equal(bill.discountTotal, 195)
    assert.equal(bill.totalBill, 405)
    assert.equal(bill.advancePaid, 405)
    assert.equal(bill.balanceDue, 0)
    const stored = JSON.parse(sql(`select data from offline_orders where id='${id}';`))
    assert.equal(stored.discount.manual.reason, 'Regular customer')
    assert.equal(stored.discount.appliedBy, 'Employee')
    assert.equal(stored.totalBill, 405)
    const retry = sell()
    assert.deepEqual(retry.discount, bill.discount)
    assert.equal(retry.advancePaid, 405)
    assert.equal(sql(`select count(*) from inventory_events where event_type='sold';`), '3')
    assert.equal(sql(`select data->>'quantity' from fc_fabrics where id='${product}';`), '3')
  }
})

test('team table rules: one active manager, manager must be BR', () => {
  const add = (username, role, store, active = true) => sql(`insert into offline_team_members(username,display_name,role,store_id,password_hash,active,created_by) values('${username}','${username}','${role}','${store}','scrypt$x',${active},'Owner');`)
  add('mona', 'manager', 'br')
  assert.throws(() => add('maya', 'manager', 'br'), /duplicate key|unique/)
  add('old.manager', 'manager', 'br', false)
  assert.throws(() => add('fcmanager', 'manager', 'fc', false), /offline_team_manager_store/)
  add('fia', 'staff', 'fc')
  assert.throws(() => add('Fia2', 'staff', 'fc'), /check/)
  assert.throws(() => add('fia', 'staff', 'br'), /duplicate key|unique/)
  add('floater', 'staff', 'both')
  assert.throws(() => add('bothmanager', 'manager', 'both', false), /offline_team_manager_store/)
  assert.throws(() => add('online.staff', 'staff', 'online'), /offline_team_members_store_id_check/)
})

test('a mixed SKU quantity and physical label share one stock deduction and retry safely', () => {
  const product = '00000000-0000-4000-8000-000000000087'
  sql(`insert into product_types(name) values('Kurta') on conflict do nothing;
    insert into fc_fabrics(id,store_id,data) values('${product}','br',
    '{"name":"Mixed scan outfit","itemType":"Kurta","sellingPrice":200,"quantity":3,"stockBreakdown":{"M":3}}');
    insert into inventory_units(barcode,product_id,unit_type,item_name,location_type,status,size,current_quantity)
      values('MIX-1','${product}','outfit','Mixed scan outfit','br','available','M',1),('MIX-2','${product}','outfit','Mixed scan outfit','br','available','M',1);`)
  const request = {
    requestId: '00000000-0000-4000-8000-000000000088', orderId: '00000000-0000-4000-8000-000000000089',
    storeId: 'br', customerName: 'Test buyer', phone: '', paymentMode: 'Cash', advancePaid: 400,
    items: [{ id: '00000000-0000-4000-8000-000000000090', stockId: `fc_fab:${product}`, size: 'M', qty: 2, price: 200, barcodes: ['MIX-1'], jobs: [] }],
    customerJobs: [],
  }
  const sell = () => JSON.parse(sql(`select unified_offline_checkout(${json(request)},'Test owner','owner');`))
  const bill = sell()
  assert.equal(bill.totalBill, 400)
  assert.equal(bill.advancePaid, 400)
  assert.equal(sql(`select data->'stockBreakdown'->>'M' from fc_fabrics where id='${product}'`), '1')
  assert.equal(sql("select count(*) from inventory_units where barcode in ('MIX-1','MIX-2') and status='sold'"), '2')
  assert.equal(sell().totalBill, 400)
  assert.equal(sql("select count(*) from inventory_events where event_type='sold'"), '2')
  assert.equal(sql(`select data->'stockBreakdown'->>'M' from fc_fabrics where id='${product}'`), '1')
})

test('new team tables are closed to browser keys', () => {
  for (const table of ['offline_team_members', 'offline_approval_requests', 'offline_shift_cash_counts', 'offline_team_activity']) {
    assert.equal(sql(`select has_table_privilege('anon','public.${table}','select') or has_table_privilege('authenticated','public.${table}','select');`), 'f', table)
  }
})
