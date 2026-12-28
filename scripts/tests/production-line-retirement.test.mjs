import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { sql } from './tailor-db.mjs'

const read = path => readFileSync(path, 'utf8')
const migrationBody = path => read(path).replace(/^begin;\s*/i, '').replace(/commit;\s*$/i, '')

test('Prod Line is removed without removing historical costs, Samples or Master Offline', () => {
  const page = read('src/app/page.tsx')
  assert.equal(existsSync('src/components/ProductionLine.tsx'), false)
  assert.doesNotMatch(page, /production_line|ProductionLine|productionLineItems|PROD_LINE_META|Prod Line|sampleItems|SAMPLES_TABLE/)
  assert.match(page, /supabase\.from\('production_batches'\)\.select\(BATCHES_META\)/)
  assert.match(page, /<Orders[\s\S]*?productionBatches=\{productionBatches\}/)
  assert.match(page, /<SalesTrends[\s\S]*?productionBatches=\{productionBatches\}/)
  assert.match(page, /<Samples userProfile=/)
  assert.match(page, /<OfflineStore/)
})

test('production retirement freezes legacy and mirrored batches without changing stock or history', {
  skip: !process.env.TEST_DATABASE_URL && 'Requires the isolated test database',
}, () => {
  const tables = ['production_line', 'production_batches', 'fabrics', 'inventory_units', 'inventory_events', 'tailor_order_reservations', 'tailor_stock_events', 'offline_orders']
  const snapshots = tables.map(table => `
    insert into retirement_snapshots
      select '${table}', coalesce(jsonb_agg(to_jsonb(row) order by to_jsonb(row)::text), '[]'::jsonb) from public.${table} row;
  `).join('')
  const result = sql(`
    begin;
    insert into production_batches(id,"outfitName","totalPieces","totalCostPerPiece",status) values
      ('prod-retire:batch','Historical outfit',4,600,'In Progress'),
      ('tf:prod-retire:batch','Historical floor outfit',2,500,'Completed');
    insert into production_line(id,name,"currentStage") values
      ('prod-retire:line','Historical production','stitching'),
      ('tf:prod-retire:line','Historical floor production','ready_to_sell');
    grant select on public.production_line, public.production_batches to anon, authenticated, service_role;
    create temporary table retirement_snapshots(table_name text primary key, snapshot jsonb) on commit drop;
    ${snapshots}
    ${migrationBody('supabase/migrations/20261030070000_retire_readymade_tailor_floor.sql')}
    ${migrationBody('supabase/migrations/20261030080000_retire_production_line.sql')}
    ${migrationBody('supabase/migrations/20261030080000_retire_production_line.sql')}
    do $assert$
    declare
      entry record;
      current_rows jsonb;
      table_name text;
      role_name text;
      operation text;
    begin
      for entry in select * from retirement_snapshots loop
        execute format('select coalesce(jsonb_agg(to_jsonb(row) order by to_jsonb(row)::text), ''[]''::jsonb) from public.%I row',entry.table_name) into current_rows;
        if current_rows is distinct from entry.snapshot then
          raise exception 'Retirement changed data in %',entry.table_name;
        end if;
      end loop;
      foreach table_name in array array['production_line','production_batches'] loop
        foreach operation in array array[
          format('insert into public.%I(id) values(''forbidden'')',table_name),
          format('update public.%I set notes=''forbidden''',table_name),
          format('delete from public.%I',table_name),
          format('truncate public.%I',table_name),
          format('update public.%I set notes=''forbidden'' where false',table_name)
        ] loop
          begin
            execute operation;
            raise exception 'Archived production accepted write: %',operation;
          exception when sqlstate '55000' then null;
          end;
        end loop;
        foreach role_name in array array['anon','authenticated','service_role'] loop
          foreach operation in array array['INSERT','UPDATE','DELETE','TRUNCATE'] loop
            if has_table_privilege(role_name,table_name,operation) then
              raise exception '% retains % on %',role_name,operation,table_name;
            end if;
          end loop;
          if not has_table_privilege(role_name,table_name,'SELECT') then
            raise exception 'Historical read access changed for % on %',role_name,table_name;
          end if;
        end loop;
      end loop;
    end;
    $assert$;
    set local role authenticated;
    select id from production_batches where id='prod-retire:batch';
    select id from production_line where id='prod-retire:line';
    reset role;
    select 'production-retirement-ok';
    rollback;
  `)
  assert.match(result, /production-retirement-ok/)
  assert.match(result, /prod-retire:batch/)
  assert.match(result, /prod-retire:line/)
})
