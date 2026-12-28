// Binary assets are stored base64-encoded in assets-encoded/ because the
// GitHub connector used for this repo can only push UTF-8 text files.
// This script restores the exact original bytes before dev/build.
// When the real binaries are uploaded to GitHub directly, this folder
// and script can be removed; until then it is a no-op if files already match.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = JSON.parse(readFileSync(join(root, 'assets-encoded/manifest.json'), 'utf8'))
let restored = 0
for (const entry of manifest) {
  const target = join(root, entry.path)
  if (existsSync(target)) {
    const hash = createHash('sha256').update(readFileSync(target)).digest('hex')
    if (hash === entry.sha256) continue
  }
  const encoded = readFileSync(join(root, 'assets-encoded', entry.encoded), 'utf8').replace(/\s+/g, '')
  const data = Buffer.from(encoded, 'base64')
  const hash = createHash('sha256').update(data).digest('hex')
  if (hash !== entry.sha256 || data.length !== entry.size) {
    throw new Error(`Encoded asset corrupt: ${entry.path}`)
  }
  mkdirSync(dirname(target), { recursive: true })
  writeFileSync(target, data)
  restored++
}
console.log(`Binary assets ready (${manifest.length} checked, ${restored} restored)`)
