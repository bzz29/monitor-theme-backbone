// Pure helpers for scripts/asn-shards.mjs: turn sorted IP→ASN rows into
// per-shard boundary lists and encode them; the decoder is in
// src/monitor/asn-lookup.ts and must read exactly this format.
//
// A shard holds records (start, asn), each meaning "from start until the next
// record's start, the address belongs to asn" (0: not routed). Records are
// varints: the start as a delta from the previous record (the first from the
// shard's base), then the ASN. IPv4 bounds are Numbers, IPv6 the first 64 bits
// as BigInt.

export function writeVarint(out, value) {
  let v = BigInt(value)
  while (v >= 0x80n) {
    out.push(Number(v & 0x7fn) | 0x80)
    v >>= 7n
  }
  out.push(Number(v))
}

/**
 * Sorted rows { start, end, asn } → merged segments { start, asn } covering
 * everything from the first row on, gaps included as asn 0. Rows whose start
 * falls inside the previous one (IPv6 rows narrower than /64 collapse onto the
 * same 64-bit start) are skipped: the first row there keeps it.
 */
export function segmentsOf(rows, one) {
  const segments = []
  let next = null
  for (const row of rows) {
    if (next !== null && row.start < next) continue
    if (next !== null && row.start > next) segments.push({ start: next, asn: 0 })
    const last = segments[segments.length - 1]
    if (!(last && last.asn === row.asn && next === row.start)) segments.push({ start: row.start, asn: row.asn })
    next = row.end + one
  }
  if (next !== null) segments.push({ start: next, asn: 0 })
  return segments
}

/**
 * Segments → Map(shard key → records). `bits` is the width of the address
 * space (32, or 64 for IPv6's first half) and `keyBits` how many leading bits
 * name a shard. A segment reaching into a later shard is restated at that
 * shard's base; unrouted space needs no record there.
 */
export function shard(segments, bits, keyBits) {
  const big = bits > 32
  const shiftN = bits - keyBits
  const keyOf = (start) => (big ? Number(start >> BigInt(shiftN)) : Math.floor(start / 2 ** shiftN))
  const baseOf = (key) => (big ? BigInt(key) << BigInt(shiftN) : key * 2 ** shiftN)
  const shards = new Map()
  const push = (key, record) => {
    if (!shards.has(key)) shards.set(key, [])
    shards.get(key).push(record)
  }
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i]
    const first = keyOf(seg.start)
    push(first, seg)
    if (!seg.asn) continue
    const end = i + 1 < segments.length ? segments[i + 1].start - (big ? 1n : 1) : null
    const last = end === null ? first : keyOf(end)
    // A single AS spanning many shards is rare (a /12 is 16 IPv6 shards); bounded regardless.
    for (let key = first + 1; key <= last && key <= first + 4096; key++) push(key, { start: baseOf(key), asn: seg.asn })
  }
  // A shard of nothing but unrouted space answers nothing.
  for (const [key, records] of shards) if (!records.some((r) => r.asn)) shards.delete(key)
  return { shards, baseOf }
}

export function encodeShard(records, base) {
  const out = []
  let prev = base
  for (const r of records) {
    writeVarint(out, r.start - prev)
    writeVarint(out, r.asn)
    prev = r.start
  }
  return Uint8Array.from(out)
}

/** "HANDLE - Organisation" → the organisation; the handle where the registry put an address there instead. */
export function asName(description) {
  const text = (description || '').replace(/\s+/g, ' ').trim()
  const at = text.indexOf(' - ')
  const handle = at > 0 ? text.slice(0, at) : text
  const org = at > 0 ? text.slice(at + 3) : ''
  const addressLike = /^no\.?\s*\d|\b(street|road|avenue|building|floor|district)\b/i.test(org)
  return (org && !addressLike ? org : handle).slice(0, 48)
}
