import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { sql } from './tailor-db.mjs'

test('Tailor Floor retirement preserves history, freezes documents and keeps shared sales operational', {
  skip: !process.env.TEST_DATABASE_URL && 'Requires the isolated test database',
}, () => {
  const migration = readFileSync('supabase/migrations/20261030070000_retire_readymade_tailor_floor.sql', 'utf8')
    .replace(/^begin;\s*/i, '').replace(/commit;\s*$/i, '')
  const productionRetirement = readFileSync('supabase/migrations/20261030080000_retire_production_line.sql', 'utf8')
    .replace(/^begin;\s*/i, '').replace(/commit;\s*$/i, '')
  // Everything, including DDL and grants, rolls back: later suites can still reset their fixtures.
  const result = sql(`
    begin;
    insert into fabrics(id,name,type,"stockBreakdown")
      values('retirement:outfit','Retirement test outfit','outfit','{"M":4}');
    insert into production_orders(id,platform,"orderNumber",status,"createdAt") values
      ('retirement:cancel','Shopify','RETIRE-CANCEL','Cancelled',now()),
      ('retirement:sale','Shopify','RETIRE-SALE','Order Placed',now());
    insert into tailor_order_links(order_id,platform,order_number)
      values('retirement:cancel','Shopify','RETIRE-CANCEL');
    insert into tailor_order_reservations(order_id,product_id,size,quantity,dispatched_quantity)
      values('retirement:cancel','retirement:outfit','M',2,0);
    insert into tailor_floor_documents(collection_name,document_id,data) values
      ('priority_tasks','retirement:pending','{"status":"pending","createdBy":"Order demand","linkedOrderId":"retirement:cancel","quantity":2}'),
      ('ledger','retirement:history','{"type":"note","imageUrls":{"chest":"original-photo"},"note":"Preserve this history"}');
    create temporary table test_tailor_retirement_snapshot on commit drop as
      select
        (select jsonb_agg(to_jsonb(d) order by collection_name,document_id) from tailor_floor_documents d) documents,
        (select jsonb_agg(to_jsonb(r) order by order_id,product_id,size) from tailor_order_reservations r) reservations,
        (select jsonb_agg(to_jsonb(s) order by event_key) from tailor_stock_events s) stock_events,
        (select jsonb_agg(to_jsonb(f) order by id) from fabrics f) stock,
        (select jsonb_agg(to_jsonb(u) order by id) from inventory_units u) units,
        (select jsonb_agg(to_jsonb(o) order by id) from offline_orders o) offline_orders,
        (select pg_get_functiondef('public.tailor_apply_stock(text,text,text,numeric,text,text,text,jsonb)'::regprocedure)) stock_writer;
    ${migration}
    ${migration}
    ${productionRetirement}
    do $assert$
    declare
      operation text;
      role_name text;
      signature text;
    begin
      if (select documents from test_tailor_retirement_snapshot) is distinct from
          (select jsonb_agg(to_jsonb(d) order by collection_name,document_id) from tailor_floor_documents d)
        or (select reservations from test_tailor_retirement_snapshot) is distinct from
          (select jsonb_agg(to_jsonb(r) order by order_id,product_id,size) from tailor_order_reservations r)
        or (select stock_events from test_tailor_retirement_snapshot) is distinct from
          (select jsonb_agg(to_jsonb(s) order by event_key) from tailor_stock_events s)
        or (select stock from test_tailor_retirement_snapshot) is distinct from
          (select jsonb_agg(to_jsonb(f) order by id) from fabrics f)
        or (select units from test_tailor_retirement_snapshot) is distinct from
          (select jsonb_agg(to_jsonb(u) order by id) from inventory_units u)
        or (select offline_orders from test_tailor_retirement_snapshot) is distinct from
          (select jsonb_agg(to_jsonb(o) order by id) from offline_orders o)
        or (select stock_writer from test_tailor_retirement_snapshot) is distinct from
          pg_get_functiondef('public.tailor_apply_stock(text,text,text,numeric,text,text,text,jsonb)'::regprocedure)
      then raise exception 'Retirement altered preserved data or shared stock writer'; end if;

      foreach operation in array array[
        'insert into tailor_floor_documents(collection_name,document_id,data) values(''ledger'',''retirement:new'',''{}'')',
        'update tailor_floor_documents set data=''{}'' where document_id=''retirement:history''',
        'delete from tailor_floor_documents where document_id=''retirement:history''',
        'truncate tailor_floor_documents',
        'update tailor_floor_documents set data=''{}'' where false'
      ] loop
        begin
          execute operation;
          raise exception 'Archived documents accepted a write: %', operation;
        exception when sqlstate '55000' then null;
        end;
      end loop;
      foreach role_name in array array['anon','authenticated','service_role'] loop
        foreach operation in array array['INSERT','UPDATE','DELETE','TRUNCATE'] loop
          if has_table_privilege(role_name,'public.tailor_floor_documents',operation) then
            raise exception 'Role % retains % access',role_name,operation;
          end if;
        end loop;
        foreach signature in array array[
          'tailor_write_document(text,text,jsonb,boolean,text)',
          'tailor_write_document_manual_stock(text,text,jsonb,boolean,text)',
          'tailor_start_live(uuid,jsonb,text,text,text)',
          'tailor_start_live_manual_stock(uuid,jsonb,text,text,text)',
          'tailor_start_legacy(uuid,jsonb,text,text,text)',
          'tailor_undo_live_start(uuid,text,numeric,text,text)',
          'tailor_undo_live_start_manual_stock(uuid,text,numeric,text,text)',
          'tailor_approve_order_task(text,integer,text)',
          'tailor_correct_order_task_product(text,text,integer,text)',
          'tailor_manage_task(text,text,jsonb,text)',
          'tailor_dispatch_myntra_task(text,text)',
          'tailor_manual_dispatch(text,text,text,text,integer,text)',
          'tailor_reverse_dispatch(text,text,text)'
        ] loop
          if has_function_privilege(role_name,signature,'EXECUTE') then
            raise exception 'Role % can still execute retired RPC %',role_name,signature;
          end if;
        end loop;
      end loop;
      if not has_table_privilege('service_role','tailor_floor_documents','SELECT')
        or not has_table_privilege('service_role','tailor_floor_documents_list','SELECT') then
        raise exception 'Historical archive lost service read access';
      end if;
      foreach signature in array array[
        'tailor_apply_stock(text,text,text,numeric,text,text,text,jsonb)',
        'tailor_sync_order(text,jsonb,boolean,text,boolean)',
        'tailor_stock_availability()',
        'tailor_dispatch_order(text,text,jsonb,text)',
        'manual_inventory_adjustment(uuid,text,text,numeric,text,text)'
      ] loop
        if not has_function_privilege('service_role',signature,'EXECUTE') then
          raise exception 'Shared stock RPC was disabled: %',signature;
        end if;
      end loop;
    end;
    $assert$;
    set local role service_role;
    select tailor_sync_order('retirement:cancel','[]',false,'Retirement test');
    select tailor_stock_availability();
    select tailor_sync_order('retirement:sale','[{"productId":"retirement:outfit","size":"M","quantity":1}]',true,'Retirement test');
    select tailor_sync_order('retirement:sale','[{"productId":"retirement:outfit","size":"M","quantity":1}]',true,'Retirement test');
    reset role;
    do $assert$
    begin
      if (select data->>'status' from tailor_floor_documents where document_id='retirement:pending') <> 'pending'
        or (select quantity from tailor_order_reservations where order_id='retirement:cancel') <> 2
        or (select state from tailor_order_links where order_id='retirement:cancel') <> 'cancelled'
        or (select ("stockBreakdown"->>'M')::integer from fabrics where id='retirement:outfit') <> 3
        or (select count(*) from tailor_stock_events where reference_id='retirement:sale') <> 1
      then raise exception 'Shared cancellation or retry-safe dispatch failed'; end if;
      if (select offline_orders from test_tailor_retirement_snapshot) is distinct from
        (select jsonb_agg(to_jsonb(o) order by id) from offline_orders o) then
        raise exception 'Master Offline orders changed';
      end if;
    end;
    $assert$;
    select 'tailor-retirement-ok';
    rollback;
  `)
  assert.match(result, /tailor-retirement-ok/)
})

test('Tailor Floor restoration reopens service-role saves while Production Line and shared stock stay retired', {
  skip: !process.env.TEST_DATABASE_URL && 'Requires the isolated test database',
}, () => {
  const strip = file => readFileSync(file, 'utf8').replace(/^begin;\s*/i, '').replace(/commit;\s*$/i, '')
  const retirement = strip('supabase/migrations/20261030070000_retire_readymade_tailor_floor.sql')
  const productionRetirement = strip('supabase/migrations/20261030080000_retire_production_line.sql')
  const restoration = strip('supabase/migrations/20261031020000_restore_readymade_tailor_floor.sql')
  // Everything, including DDL, grants and fixture writes, rolls back.
  const result = sql(`
    begin;
    insert into fabrics(id,name,type,"currentLength","costPerMeter") values('restore:fabric','Restore fabric','fabric',50,100);
    insert into fabrics(id,name,type,"parentFabricId","lengthRequiredPerOutfit","stockBreakdown")
      values('restore:outfit','Restore outfit','outfit','restore:fabric',2,'{"M":4}');
    insert into production_orders(id,platform,"orderNumber",status,"createdAt")
      values('restore:cancel','Shopify','RESTORE-CANCEL','Cancelled',now());
    insert into tailor_order_links(order_id,platform,order_number) values('restore:cancel','Shopify','RESTORE-CANCEL');
    insert into tailor_floor_documents(collection_name,document_id,data) values
      ('priority_tasks','restore:demand','{"status":"pending","createdBy":"Order demand","linkedOrderId":"restore:cancel","quantity":1}'),
      ('ledger','restore-test-history','{"type":"note","note":"preserve"}');
    create temporary table restore_test_snapshot on commit drop as select
      (select to_jsonb(d) from tailor_floor_documents d where collection_name='ledger' and document_id='restore-test-history') history,
      (select jsonb_agg(to_jsonb(f) order by id) from fabrics f) stock,
      (select jsonb_agg(to_jsonb(u) order by id) from inventory_units u) units,
      (select jsonb_agg(to_jsonb(e) order by id) from inventory_events e) inventory_events,
      (select jsonb_agg(to_jsonb(s) order by event_key) from tailor_stock_events s) stock_events,
      (select jsonb_agg(to_jsonb(r) order by order_id,product_id,size) from tailor_order_reservations r) reservations,
      (select jsonb_agg(to_jsonb(o) order by id) from offline_orders o) offline_orders,
      (select jsonb_agg(to_jsonb(l) order by id) from production_line l) production_line,
      (select jsonb_agg(to_jsonb(b) order by id) from production_batches b) production_batches,
      (select pg_get_functiondef('public.tailor_apply_stock(text,text,text,numeric,text,text,text,jsonb)'::regprocedure)) stock_writer,
      (select pg_get_functiondef('public.tailor_write_document_manual_stock(text,text,jsonb,boolean,text)'::regprocedure)) manual_writer;
    ${retirement}
    ${productionRetirement}
    ${restoration}
    ${restoration}
    do $assert$
    declare
      signature text;
      role_name text;
    begin
      if exists(select 1 from pg_trigger where tgrelid='public.tailor_floor_documents'::regclass
        and tgname='retired_tailor_floor_read_only' and not tgisinternal) then
        raise exception 'Tailor retirement trigger remains installed';
      end if;
      foreach role_name in array array['anon','authenticated'] loop
        foreach signature in array array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE'] loop
          if has_table_privilege(role_name,'public.tailor_floor_documents',signature) then
            raise exception 'Role % received % access to the Tailor Floor archive',role_name,signature;
          end if;
        end loop;
      end loop;
      foreach signature in array array[
        'tailor_write_document(text,text,jsonb,boolean,text)',
        'tailor_write_document_manual_stock(text,text,jsonb,boolean,text)',
        'tailor_start_live(uuid,jsonb,text,text,text)',
        'tailor_start_live_manual_stock(uuid,jsonb,text,text,text)',
        'tailor_start_legacy(uuid,jsonb,text,text,text)',
        'tailor_undo_live_start(uuid,text,numeric,text,text)',
        'tailor_undo_live_start_manual_stock(uuid,text,numeric,text,text)',
        'tailor_approve_order_task(text,integer,text)',
        'tailor_correct_order_task_product(text,text,integer,text)',
        'tailor_manage_task(text,text,jsonb,text)',
        'tailor_dispatch_myntra_task(text,text)',
        'tailor_manual_dispatch(text,text,text,text,integer,text)',
        'tailor_reverse_dispatch(text,text,text)'
      ] loop
        if not has_function_privilege('service_role',signature,'EXECUTE') then
          raise exception 'Service role cannot execute restored Tailor Floor RPC %',signature;
        end if;
        foreach role_name in array array['anon','authenticated'] loop
          if has_function_privilege(role_name,signature,'EXECUTE') then
            raise exception 'Role % can execute restored Tailor Floor RPC %',role_name,signature;
          end if;
        end loop;
      end loop;
      if position('data->>''createdBy''=''Order demand''' in pg_get_functiondef(
          'public.tailor_sync_order(text,jsonb,boolean,text,boolean)'::regprocedure)) = 0
        or position('Retired Tailor Floor task history is immutable' in pg_get_functiondef(
          'public.tailor_sync_order(text,jsonb,boolean,text,boolean)'::regprocedure)) > 0 then
        raise exception 'The checked cancellation-only task update was not restored';
      end if;
      if (select stock_writer from restore_test_snapshot) is distinct from
          pg_get_functiondef('public.tailor_apply_stock(text,text,text,numeric,text,text,text,jsonb)'::regprocedure)
        or (select manual_writer from restore_test_snapshot) is distinct from
          pg_get_functiondef('public.tailor_write_document_manual_stock(text,text,jsonb,boolean,text)'::regprocedure) then
        raise exception 'Restoration replaced the shared stock writer or manual-stock wrapper';
      end if;
    end;
    $assert$;

    set local role service_role;
    select tailor_write_document_manual_stock('config','restore:config',
      '{"tailors":[{"name":"Asha","active":true}],"products":["restore:outfit"]}',false,'Restore test');
    select tailor_write_document_manual_stock('config','restore:config','{"tailors":[{"name":"Asha","active":false}]}',true,'Restore test');
    select tailor_write_document_manual_stock('priority_tasks','restore:task','{"product":"Restore outfit","productId":"restore:outfit",
      "size":"M","quantity":2,"workType":"Both","pieceRate":250,"platform":"Shopify / Website","orderNumber":"",
      "assignee":"Asha","priority":"3","status":"pending","createdBy":"Restore test"}',false,'Restore test');
    select tailor_manage_task('restore:task','edit','{"priority":"1"}','Restore test');
    select tailor_write_document_manual_stock('ledger','restore:note','{"type":"note","note":"Restored floor note","date":"2026-10-31"}',false,'Restore test');
    select tailor_write_document_manual_stock('ledger','restore:note','{"note":"Restored floor note, corrected"}',true,'Restore test');
    select tailor_sync_order('restore:cancel','[]',false,'Restore test');
    reset role;
    do $assert$
    begin
      if (select data->'tailors'->0->>'active' from tailor_floor_documents where collection_name='config' and document_id='restore:config') <> 'false'
        or (select data->>'products' from tailor_floor_documents where collection_name='config' and document_id='restore:config') is null
        or (select data->>'priority' from tailor_floor_documents where collection_name='priority_tasks' and document_id='restore:task') <> '1'
        or (select data->>'status' from tailor_floor_documents where collection_name='priority_tasks' and document_id='restore:task') <> 'pending'
        or (select data->>'note' from tailor_floor_documents where collection_name='ledger' and document_id='restore:note') <> 'Restored floor note, corrected'
        or (select data->>'status' from tailor_floor_documents where collection_name='priority_tasks' and document_id='restore:demand') <> 'cancelled'
      then raise exception 'Restored service-role Tailor Floor saves or order cancellation did not persist'; end if;
      if (select history from restore_test_snapshot) is distinct from (select to_jsonb(d) from tailor_floor_documents d
          where collection_name='ledger' and document_id='restore-test-history')
        or (select stock from restore_test_snapshot) is distinct from (select jsonb_agg(to_jsonb(f) order by id) from fabrics f)
        or (select units from restore_test_snapshot) is distinct from (select jsonb_agg(to_jsonb(u) order by id) from inventory_units u)
        or (select inventory_events from restore_test_snapshot) is distinct from (select jsonb_agg(to_jsonb(e) order by id) from inventory_events e)
        or (select stock_events from restore_test_snapshot) is distinct from (select jsonb_agg(to_jsonb(s) order by event_key) from tailor_stock_events s)
        or (select reservations from restore_test_snapshot) is distinct from (select jsonb_agg(to_jsonb(r) order by order_id,product_id,size) from tailor_order_reservations r)
        or (select offline_orders from restore_test_snapshot) is distinct from (select jsonb_agg(to_jsonb(o) order by id) from offline_orders o)
      then raise exception 'Config/task/ledger saves changed stock, history or orders'; end if;
    end;
    $assert$;

    set local role service_role;
    select tailor_write_document_manual_stock('ledger','restore:cut','{"type":"production","product":"Restore outfit","productId":"restore:outfit",
      "platform":"Shopify / Website","orderNumber":"","workType":"Cut","sizes":{"M":2},"totalPieces":2,"pieceRate":100,"tailor":"Asha","qcStatus":"pending"}',false,'Restore test');
    select tailor_write_document_manual_stock('ledger','restore:cut','{"qcStatus":"approved"}',true,'Restore test');
    reset role;
    do $assert$
    declare
      operation text;
    begin
      if (select production_line from restore_test_snapshot) is distinct from (select jsonb_agg(to_jsonb(l) order by id) from production_line l)
        or (select production_batches from restore_test_snapshot) is distinct from (select jsonb_agg(to_jsonb(b) order by id) from production_batches b)
      then raise exception 'Restored Tailor Floor wrote to the retired Production Line'; end if;
      if (select ("stockBreakdown"->>'M')::integer from fabrics where id='restore:outfit') <> 4
        or (select units from restore_test_snapshot) is distinct from (select jsonb_agg(to_jsonb(u) order by id) from inventory_units u)
      then raise exception 'Cutting production changed finished outfit stock'; end if;
      if not exists(select 1 from tailor_production_batches where id='restore:cut' and work_type='Cut')
        or (select data->>'qcStatus' from tailor_floor_documents where collection_name='ledger' and document_id='restore:cut') <> 'approved'
        or (select data->>'status' from tailor_floor_documents where collection_name='priority_tasks' and document_id='stitch:restore:cut:M') <> 'pending'
      then raise exception 'Restored cutting production or approval did not persist'; end if;
      if (select count(*) from pg_trigger where not tgisinternal and tgenabled='A' and
          ((tgrelid='public.production_line'::regclass and tgname='retired_production_line_read_only')
          or (tgrelid='public.production_batches'::regclass and tgname='retired_production_batches_read_only'))) <> 2
      then raise exception 'Production Line retirement triggers were not retained'; end if;
      foreach operation in array array[
        'insert into production_line(id) values(''restore:line'')',
        'update production_line set notes=notes where false',
        'update production_batches set notes=notes where false'
      ] loop
        begin
          execute operation;
          raise exception 'Retired Production Line accepted a write: %', operation;
        exception when sqlstate '55000' then null;
        end;
      end loop;
      if has_table_privilege('service_role','public.production_line','INSERT')
        or has_table_privilege('service_role','public.production_batches','UPDATE') then
        raise exception 'Restoration re-granted Production Line writes';
      end if;
    end;
    $assert$;
    select 'tailor-restoration-ok';
    rollback;
  `)
  assert.match(result, /tailor-restoration-ok/)
})
