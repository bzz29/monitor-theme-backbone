// Global IP→ASN lookup from the sharded table in /asn/ (built by
// scripts/asn-shards.mjs from iptoasn.com data). The browser fetches only
// /asn/index.json, the one range shard covering the address, and one shard of
// AS names, all from the hub; the address itself is never sent anywhere.
// Each shard is gzipped by the build, since the hub serves theme files as they are.
import { parseIPv4, parseIPv6High64 } from './carrier-lookup.ts'

type Manifest = { generated: string; nameShards: number; v4: number[]; v6: string[] }
export type AsnMatch = { asn: number; isp: string }

/** Records (start, asn) from one shard: varint start deltas from the shard's base, then varint ASNs. */
export function decodeShard(bytes: Uint8Array, base: bigint): Array<{ start: bigint; asn: number }> {
  const records: Array<{ start: bigint; asn: number }> = []
  let at = 0
  const varint = (): bigint => {
    let value = 0n
    let shift = 0n
    for (;;) {
      if (at >= bytes.length) throw new Error('truncated shard')
      const byte = bytes[at++]
      value |= BigInt(byte & 0x7f) << shift
      if (byte < 0x80) return value
      shift += 7n
    }
  }
  let start = base
  while (at < bytes.length) {
    start += varint()
    records.push({ start, asn: Number(varint()) })
  }
  return records
}

/** The ASN of the last record starting at or before `key`; null before the first, or in unrouted space. */
export function asnAt(records: Array<{ start: bigint; asn: number }>, key: bigint): number | null {
  let lo = 0
  let hi = records.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (records[mid].start <= key) {
      found = mid
      lo = mid + 1
    } else {
      hi = mid - 1
    }
  }
  return found >= 0 && records[found].asn ? records[found].asn : null
}

export function nameIn(text: string, asn: number): string | null {
  const prefix = `${asn}\t`
  for (const line of text.split('\n')) if (line.startsWith(prefix)) return line.slice(prefix.length) || null
  return null
}

async function gunzip(path: string): Promise<Uint8Array> {
  const res = await fetch(path, { cache: 'force-cache' })
  // The hub answers a path it does not have with the theme's index.html.
  if (!res.ok || res.headers.get('content-type')?.includes('text/html') || !res.body) throw new Error(`no ${path}`)
  return new Uint8Array(await new Response(res.body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer())
}

let manifest: Promise<Manifest | null> | undefined
function loadManifest(): Promise<Manifest | null> {
  manifest ??= fetch('/asn/index.json', { cache: 'no-cache' })
    .then((res) => (res.ok && res.headers.get('content-type')?.includes('json') ? (res.json() as Promise<Manifest>) : null))
    .catch(() => null)
  return manifest
}

export async function lookupGlobal(address: string): Promise<AsnMatch | null> {
  if (typeof DecompressionStream !== 'function') return null
  try {
    const index = await loadManifest()
    if (!index) return null
    let records: Array<{ start: bigint; asn: number }>
    let key: bigint
    const v4 = parseIPv4(address)
    if (v4 !== null) {
      const shardKey = Math.floor(v4 / 2 ** 24)
      if (!index.v4.includes(shardKey)) return null
      records = decodeShard(await gunzip(`/asn/v4/${shardKey}.bin`), BigInt(shardKey) << 24n)
      key = BigInt(v4)
    } else {
      const high = parseIPv6High64(address)
      if (high === null) return null
      const shardKey = Number(high >> 48n).toString(16)
      if (!index.v6.includes(shardKey)) return null
      records = decodeShard(await gunzip(`/asn/v6/${shardKey}.bin`), BigInt(`0x${shardKey}`) << 48n)
      key = high
    }
    const asn = asnAt(records, key)
    if (!asn) return null
    const names = new TextDecoder().decode(await gunzip(`/asn/names/${asn % index.nameShards}.bin`))
    return { asn, isp: nameIn(names, asn) ?? `AS${asn}` }
  } catch {
    return null
  }
}
