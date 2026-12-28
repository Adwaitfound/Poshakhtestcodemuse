import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const rootCollections = ['config', 'ledger', 'priority_tasks', 'settings']
const usage = 'Usage: node scripts/export-tailor-firestore.mjs --project tailordaily --output /absolute/path/tailordaily-export.json'

export function parseExportArgs(args) {
  const values = {}
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index]
    if (!['--project', '--output'].includes(key) || !args[index + 1] || args[index + 1].startsWith('--') || key in values) throw new Error(usage)
    values[key] = args[index + 1]
  }
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(values['--project'] || '') || !values['--output']) throw new Error(usage)
  return { projectId: values['--project'], output: resolve(values['--output']) }
}

export async function exportTailorFirestore({ projectId, accessToken, fetchImpl = fetch, includeSubcollections = true, collectionsToRead = rootCollections }) {
  if (!/^[a-z][a-z0-9-]{4,28}[a-z0-9]$/.test(projectId)) throw new Error('Invalid Firebase Project ID.')
  if (!accessToken || /\s/.test(accessToken)) throw new Error('Google authentication is missing. Run gcloud auth login locally.')
  if (!Array.isArray(collectionsToRead) || !collectionsToRead.length || collectionsToRead.some(name => !rootCollections.includes(name)) || new Set(collectionsToRead).size !== collectionsToRead.length) throw new Error('Invalid Tailor Floor export collections.')
  const prefix = `projects/${projectId}/databases/(default)/documents`
  const base = `https://firestore.googleapis.com/v1/${prefix}`
  const collections = {}
  const documents = []
  const seenDocuments = new Set()

  async function request(url, body) {
    const response = await fetchImpl(url, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${accessToken}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(120_000),
    })
    if (!response.ok) {
      const guidance = response.status === 401 ? 'Run gcloud auth login again.'
        : response.status === 403 ? 'Use the Google account that can view this project in Firebase; it needs Firestore read permissions.'
          : 'Check the Project ID, default database and Firestore API availability.'
      throw new Error(`Firestore export failed (HTTP ${response.status}). ${guidance} No completed export was saved.`)
    }
    return response.json()
  }

  async function pages(load, consume) {
    let token = ''
    const seenTokens = new Set()
    do {
      const page = await load(token)
      await consume(page)
      token = page.nextPageToken || ''
      if (typeof token !== 'string' || (token && seenTokens.has(token))) throw new Error('Firestore returned invalid or repeating pagination. Export stopped.')
      if (token) seenTokens.add(token)
    } while (token)
  }

  async function readCollection(path) {
    if (path in collections) throw new Error('Firestore returned a duplicate collection path. Export stopped.')
    collections[path] = []
    await pages(async token => {
      const url = new URL(`${base}/${path.split('/').map(encodeURIComponent).join('/')}`)
      url.searchParams.set('pageSize', '300')
      if (includeSubcollections) url.searchParams.set('showMissing', 'true')
      if (token) url.searchParams.set('pageToken', token)
      return request(url)
    }, async page => {
      if (page.documents !== undefined && !Array.isArray(page.documents)) throw new Error('Firestore returned invalid documents. Export stopped.')
      for (const document of page.documents || []) {
        const expected = `${prefix}/${path}/`
        if (typeof document.name !== 'string' || !document.name.startsWith(expected)) throw new Error('Firestore returned a document outside the requested collection. Export stopped.')
        const id = document.name.slice(expected.length)
        if (!id || id.includes('/') || seenDocuments.has(document.name)) throw new Error('Firestore returned an invalid or duplicate document ID. Export stopped.')
        seenDocuments.add(document.name)
        const documentPath = `${path}/${id}`
        const missing = !document.createTime && !document.updateTime && !document.fields
        if (!missing) {
          collections[path].push(documentPath)
          // Retain native Firestore types, IDs and timestamps without lossy conversion.
          documents.push({ path: documentPath, id, document })
        }
        if (includeSubcollections) await pages(token => request(`${base}/${documentPath.split('/').map(encodeURIComponent).join('/')}:listCollectionIds`, { pageSize: 300, ...(token ? { pageToken: token } : {}) }), async childPage => {
          if (childPage.collectionIds !== undefined && !Array.isArray(childPage.collectionIds)) throw new Error('Firestore returned invalid subcollections. Export stopped.')
          for (const child of childPage.collectionIds || []) {
            if (typeof child !== 'string' || !child || child.includes('/')) throw new Error('Firestore returned an invalid subcollection ID. Export stopped.')
            await readCollection(`${documentPath}/${child}`)
          }
        })
      }
    })
  }

  for (const collection of collectionsToRead) await readCollection(collection)
  return {
    format: 'poshakh-tailor-firestore-export',
    version: 1,
    projectId,
    database: '(default)',
    exportedAt: new Date().toISOString(),
    rootCollections: collectionsToRead,
    includesSubcollections: includeSubcollections,
    collections,
    documents,
    notes: [
      'Read-only export. No Firebase, Supabase, stock or earnings writes.',
      'Documents are read over time, not as a single consistent snapshot. Pause edits in the old Tailor Floor during export.',
      'Native Firestore fields are preserved. This file needs validation and duplicate review before import.',
    ],
  }
}

async function main() {
  const { projectId, output } = parseExportArgs(process.argv.slice(2))
  console.log(`Reading ${rootCollections.join(', ')} and their subcollections from ${projectId}. No writes will be made to Firebase.`)
  let token
  try {
    token = execFileSync('gcloud', ['auth', 'print-access-token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  } catch {
    throw new Error('Could not obtain local Google authentication. Run gcloud auth login in your terminal, then retry. Never paste an access token into chat.')
  }
  const result = await exportTailorFirestore({ projectId, accessToken: token })
  writeFileSync(output, `${JSON.stringify(result, null, 2)}\n`, { flag: 'wx', mode: 0o600 })
  console.log(`Saved ${result.documents.length} documents across ${Object.keys(result.collections).length} collections to ${output}.`)
  console.log('This is only an export, not an import. Keep it private and review settings for credentials before sharing.')
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => {
    console.error(`Export failed: ${error.message}`)
    process.exitCode = 1
  })
}
