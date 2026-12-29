import { inflateRawSync } from 'node:zlib'

/**
 * Minimal XLSX reader fallback. Myntra PnL workbooks are written with zip
 * data descriptors, which read-excel-file's unzipper rejects
 * ("Couldn't unzip .xlsx file contents"), so CA files could not be
 * uploaded at all. This reads the zip central directory directly and
 * inflates sheet XML with zlib — no extra dependency.
 */
const MAX_ENTRY_BYTES = 32 * 1024 * 1024

function unzipEntries(buffer: Buffer): Map<string, Buffer> {
  // End of central directory record: scan backwards for PK\x05\x06
  let eocd = -1
  for (let i = buffer.length - 22; i >= 0 && i >= buffer.length - 22 - 65536; i--) {
    if (buffer.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('Not a valid XLSX (zip) file.')
  const count = buffer.readUInt16LE(eocd + 10)
  let offset = buffer.readUInt32LE(eocd + 16)
  const entries = new Map<string, Buffer>()
  for (let n = 0; n < count; n++) {
    if (buffer.readUInt32LE(offset) !== 0x02014b50) break
    const method = buffer.readUInt16LE(offset + 10)
    const compressedSize = buffer.readUInt32LE(offset + 20)
    const nameLength = buffer.readUInt16LE(offset + 28)
    const extraLength = buffer.readUInt16LE(offset + 30)
    const commentLength = buffer.readUInt16LE(offset + 32)
    const localOffset = buffer.readUInt32LE(offset + 42)
    const name = buffer.toString('utf8', offset + 46, offset + 46 + nameLength)
    offset += 46 + nameLength + extraLength + commentLength
    if (compressedSize > MAX_ENTRY_BYTES) continue
    if (buffer.readUInt32LE(localOffset) !== 0x04034b50) continue
    const localNameLength = buffer.readUInt16LE(localOffset + 26)
    const localExtraLength = buffer.readUInt16LE(localOffset + 28)
    const dataStart = localOffset + 30 + localNameLength + localExtraLength
    const compressed = buffer.subarray(dataStart, dataStart + compressedSize)
    try {
      entries.set(name, method === 8 ? inflateRawSync(compressed) : Buffer.from(compressed))
    } catch { /* skip unreadable entry */ }
  }
  return entries
}

const decodeXml = (s: string) => s
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
  .replace(/&apos;/g, "'").replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCodePoint(parseInt(h, 16)))
  .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
  .replace(/&amp;/g, '&')

function sharedStrings(entries: Map<string, Buffer>): string[] {
  const xml = entries.get('xl/sharedStrings.xml')?.toString('utf8')
  if (!xml) return []
  const out: string[] = []
  for (const si of xml.match(/<si(?:\s[^>]*)?>[\s\S]*?<\/si>/g) || []) {
    const parts = Array.from(si.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)).map(m => decodeXml(m[1]))
    out.push(parts.join(''))
  }
  return out
}

const columnIndex = (ref: string) => {
  let index = 0
  for (const ch of ref.replace(/[^A-Z]/gi, '').toUpperCase()) index = index * 26 + (ch.charCodeAt(0) - 64)
  return index - 1
}

function sheetGrid(xml: string, strings: string[]): unknown[][] {
  const grid: unknown[][] = []
  for (const rowMatch of xml.matchAll(/<row(?:\s[^>]*)?>([\s\S]*?)<\/row>/g)) {
    const row: unknown[] = []
    for (const cell of rowMatch[1].matchAll(/<c\s([^>]*)>([\s\S]*?)<\/c>|<c\s([^>]*)\/>/g)) {
      const attrs = cell[1] || cell[3] || ''
      const inner = cell[2] || ''
      const ref = /r="([A-Z]+\d+)"/i.exec(attrs)?.[1] || ''
      const type = /t="([^"]+)"/.exec(attrs)?.[1] || ''
      const rawValue = /<v>([\s\S]*?)<\/v>/.exec(inner)?.[1]
      let value: unknown = ''
      if (type === 's' && rawValue !== undefined) value = strings[Number(rawValue)] ?? ''
      else if (type === 'inlineStr') {
        value = Array.from(inner.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)).map(m => decodeXml(m[1])).join('')
      } else if (rawValue !== undefined) {
        const num = Number(rawValue)
        value = type === 'str' || Number.isNaN(num) ? decodeXml(rawValue) : num
      }
      const index = ref ? columnIndex(ref) : row.length
      while (row.length < index) row.push('')
      row[index] = value
    }
    grid.push(row)
  }
  return grid
}

export function readXlsxGrids(buffer: Buffer): { sheet: string; data: unknown[][] }[] {
  const entries = unzipEntries(buffer)
  const strings = sharedStrings(entries)
  const workbook = entries.get('xl/workbook.xml')?.toString('utf8') || ''
  const rels = entries.get('xl/_rels/workbook.xml.rels')?.toString('utf8') || ''
  const relTargets = new Map<string, string>()
  for (const rel of rels.matchAll(/<Relationship\s[^>]*Id="([^"]+)"[^>]*Target="([^"]+)"/g)) {
    relTargets.set(rel[1], rel[2].replace(/^\//, '').replace(/^xl\//, ''))
  }
  const sheets: { sheet: string; data: unknown[][] }[] = []
  for (const sheet of workbook.matchAll(/<sheet\s[^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g)) {
    const target = relTargets.get(sheet[2])
    const xml = target ? entries.get(`xl/${target}`)?.toString('utf8') : undefined
    if (xml) sheets.push({ sheet: decodeXml(sheet[1]), data: sheetGrid(xml, strings) })
  }
  if (!sheets.length) {
    for (const [name, data] of entries) {
      if (/^xl\/worksheets\/sheet\d+\.xml$/.test(name)) {
        sheets.push({ sheet: name, data: sheetGrid(data.toString('utf8'), strings) })
      }
    }
  }
  if (!sheets.length) throw new Error('Could not read any sheet from this XLSX file.')
  return sheets
}
