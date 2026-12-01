// Builds src/monitor/carrier-table.json: the IP ranges China's major carriers
// currently announce, for naming a visitor's carrier in the browser without
// sending their address anywhere.
//
//   npm run carriers
//
// Source: RIPEstat "announced-prefixes" (RIPE NCC public routing data, the
// prefixes each AS was seen announcing over the last two weeks). The release
// workflow runs this before every build; the committed file is the fallback
// when RIPEstat cannot be reached.
import { writeFileSync } from 'node:fs'
import { flattenPrefixes, packRanges, parseV4Prefix, parseV6Prefix } from './carrier-table-lib.mjs'
import { CN_CARRIERS } from '../src/monitor/cn-carriers.ts'

// The ASNs and names, shared with the lookup (src/monitor/cn-carriers.ts).
const CARRIERS = CN_CARRIERS

const OUT = new URL('../src/monitor/carrier-table.json', import.meta.url)

async function announced(asn) {
  const url = `https://stat.ripe.net/data/announced-prefixes/data.json?resource=AS${asn}&sourceapp=probe-theme-build`
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(90_000) })
      if (!res.ok) throw new Error(`HTTP ${res.status}`)
      const body = await res.json()
      return (body.data?.prefixes || []).map((p) => p.prefix).filter(Boolean)
    } catch (cause) {
      if (attempt >= 3) throw new Error(`AS${asn}: ${cause.message}`)
      await new Promise((resolve) => setTimeout(resolve, 3000 * attempt))
    }
  }
}

const v4 = new Map()
const v6 = new Map()
for (const [asn] of CARRIERS) {
  const prefixes = await announced(asn)
  let n4 = 0
  let n6 = 0
  for (const prefix of prefixes) {
    const isV6 = prefix.includes(':')
    const parsed = isV6 ? parseV6Prefix(prefix) : parseV4Prefix(prefix)
    if (!parsed) continue
    const key = `${parsed.start}/${parsed.len}`
    const target = isV6 ? v6 : v4
    if (!target.has(key)) target.set(key, { ...parsed, asn })
    isV6 ? n6++ : n4++
  }
  console.log(`AS${asn}: ${n4} IPv4, ${n6} IPv6`)
}

// A sanity floor: a partial answer would quietly drop whole carriers.
if (v4.size < 10_000) throw new Error(`only ${v4.size} IPv4 prefixes; refusing to write a partial table`)

const asns = CARRIERS.map(([asn]) => asn)
const asnIndex = new Map(asns.map((asn, i) => [asn, i]))
const ranges4 = flattenPrefixes(v4.values(), 1)
const ranges6 = flattenPrefixes(v6.values(), 1n)
const table = {
  source: 'RIPEstat announced-prefixes (stat.ripe.net)',
  generated: new Date().toISOString().slice(0, 10),
  asns,
  names: CARRIERS.map(([, name]) => name),
  v4: Buffer.from(packRanges(ranges4, asnIndex, false)).toString('base64'),
  v6: Buffer.from(packRanges(ranges6, asnIndex, true)).toString('base64'),
}
writeFileSync(OUT, `${JSON.stringify(table)}\n`)
console.log(`carrier-table.json: ${ranges4.length} IPv4 ranges, ${ranges6.length} IPv6 ranges, ${(JSON.stringify(table).length / 1024).toFixed(0)} KiB`)
