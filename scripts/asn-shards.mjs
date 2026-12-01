// Builds public/asn/: a global IP→ASN table, sharded so a visitor's browser
// downloads only the slice holding its own address (a few KiB) plus one slice
// of AS names, and never sends the address anywhere.
//
//   npm run asn                      download from iptoasn.com and build
//   npm run asn -- --from <dir>      build from ip2asn-v4-u32.tsv.gz / ip2asn-v6.tsv.gz already in <dir>
//
// Data: iptoasn.com (public domain, PDDL v1.0), built from BGP tables and
// updated hourly. The release workflow runs this before every build; the output
// is not committed. Without it the visitor route still names Chinese carriers
// from src/monitor/carrier-table.json and leaves other visitors unnamed.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { gunzipSync, gzipSync } from 'node:zlib'
import path from 'node:path'
import { asName, encodeShard, segmentsOf, shard } from './asn-shards-lib.mjs'
import { ipv6High64 } from './carrier-table-lib.mjs'

const OUT = path.resolve('public/asn')
const SOURCE = 'https://iptoasn.com/data'
const NAME_SHARDS = 64

const fromIndex = process.argv.indexOf('--from')
const fromDir = fromIndex > 0 ? process.argv[fromIndex + 1] : null

async function load(file) {
  if (fromDir) return readFileSync(path.join(fromDir, file))
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(`${SOURCE}/${file}`, { signal: AbortSignal.timeout(300_000) })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      return Buffer.from(await res.arrayBuffer())
    } catch (cause) {
      if (attempt >= 3) throw new Error(`${file}: ${cause.message}`)
      await new Promise((resolve) => setTimeout(resolve, 5000 * attempt))
    }
  }
}

const rowsOf = (gz) => gunzipSync(gz).toString('utf8').split('\n').filter(Boolean).map((line) => line.split('\t'))

const names = new Map()
const note = (asn, description) => {
  if (asn && !names.has(asn)) names.set(asn, asName(description))
}

const v4Rows = rowsOf(await load('ip2asn-v4-u32.tsv.gz')).map(([a, b, asn, , desc]) => {
  note(Number(asn), desc)
  return { start: Number(a), end: Number(b), asn: Number(asn) }
}).filter((r) => Number.isFinite(r.start) && Number.isFinite(r.end))

const v6Rows = rowsOf(await load('ip2asn-v6.tsv.gz')).flatMap(([a, b, asn, , desc]) => {
  const start = ipv6High64(a)
  const end = ipv6High64(b)
  if (start === null || end === null) return []
  note(Number(asn), desc)
  return [{ start, end, asn: Number(asn) }]
})

// A sanity floor: a truncated download would ship a table that misses most visitors.
if (v4Rows.length < 300_000 || v6Rows.length < 50_000) {
  throw new Error(`only ${v4Rows.length} IPv4 / ${v6Rows.length} IPv6 rows; refusing to write a partial table`)
}

rmSync(OUT, { recursive: true, force: true })
const write = (rel, bytes) => {
  const file = path.join(OUT, rel)
  mkdirSync(path.dirname(file), { recursive: true })
  const packed = gzipSync(bytes, { level: 9 })
  writeFileSync(file, packed)
  return packed.length
}

let total = 0
const v4 = shard(segmentsOf(v4Rows, 1), 32, 8)
for (const [key, records] of v4.shards) total += write(`v4/${key}.bin`, encodeShard(records, v4.baseOf(key)))
const v6 = shard(segmentsOf(v6Rows, 1n), 64, 16)
for (const [key, records] of v6.shards) total += write(`v6/${key.toString(16)}.bin`, encodeShard(records, v6.baseOf(key)))

const byShard = Array.from({ length: NAME_SHARDS }, () => [])
for (const [asn, name] of names) byShard[asn % NAME_SHARDS].push(`${asn}\t${name}`)
byShard.forEach((lines, key) => (total += write(`names/${key}.bin`, Buffer.from(lines.join('\n'), 'utf8'))))

const manifest = {
  source: 'iptoasn.com (PDDL v1.0)',
  generated: new Date().toISOString().slice(0, 10),
  nameShards: NAME_SHARDS,
  v4: [...v4.shards.keys()].sort((a, b) => a - b),
  v6: [...v6.shards.keys()].sort((a, b) => a - b).map((k) => k.toString(16)),
}
writeFileSync(path.join(OUT, 'index.json'), JSON.stringify(manifest))
const files = v4.shards.size + v6.shards.size + NAME_SHARDS + 1
console.log(`public/asn: ${v4.shards.size} IPv4 + ${v6.shards.size} IPv6 + ${NAME_SHARDS} name shards, ${files} files, ${(total / 1024 / 1024).toFixed(2)} MiB, ${names.size} ASNs`)
