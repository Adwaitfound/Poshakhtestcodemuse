import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, existsSync } from 'node:fs'
import { join } from 'node:path'

// An isolated local PostgreSQL cluster; never reads app credentials or remote URLs.
const directory = join(process.cwd(), '.tailor-replica-test-db')
const port = 55440
if (existsSync(directory)) throw new Error('The local Tailor Replica test directory already exists; do not overwrite another run.')
let started = false
try {
  mkdirSync(directory)
  execFileSync('initdb', ['-D', directory, '-A', 'trust', '-U', 'postgres'], { stdio: ['ignore', 'ignore', 'inherit'] })
  execFileSync('pg_ctl', ['-D', directory, '-l', join(directory, 'server.log'), '-o', `-p ${port} -h 127.0.0.1 -k "${process.cwd()}"`, '-w', 'start'], { stdio: 'inherit' })
  started = true
  const url = `postgresql://postgres@127.0.0.1:${port}/postgres`
  execFileSync('psql', [url, '-X', '-q', '-v', 'ON_ERROR_STOP=1'], {
    input: 'create role anon; create role authenticated; create role service_role;', stdio: ['pipe', 'ignore', 'inherit'],
  })
  const result = spawnSync(process.execPath, ['--test', '--test-concurrency=1', 'scripts/tests/tailor-replica.test.mjs', 'scripts/tests/tailor-replica-api.test.mjs', 'scripts/tests/tailor-replica-sql.test.mjs'], {
    stdio: 'inherit', env: { ...process.env, TEST_DATABASE_URL: url },
  })
  process.exitCode = result.status ?? 1
} finally {
  if (started) execFileSync('pg_ctl', ['-D', directory, '-m', 'immediate', '-w', 'stop'], { stdio: 'ignore' })
  rmSync(directory, { recursive: true, force: true })
}
