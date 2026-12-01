// Pure helpers for scripts/carrier-table.mjs: parse CIDR prefixes and flatten
// them into sorted, non-overlapping ranges where the most specific prefix wins.

/** "1.2.3.0/24" → { start, end } as Numbers (IPv4). */
export function parseV4Prefix(prefix) {
  const [addr, lenText] = prefix.split('/')
  const len = Number(lenText)
  const parts = addr.split('.').map(Number)
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255) || !(len >= 0 && len <= 32)) return null
  const start = ((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]
  const size = 2 ** (32 - len)
  const aligned = start - (start % size)
  return { start: aligned, end: aligned + size - 1, len }
}

/** The first 64 bits of an IPv6 address as a BigInt; null when it does not parse. */
export function ipv6High64(address) {
  let text = address.trim().toLowerCase()
  if (text.includes('.')) return null // IPv4-embedded forms are handled as IPv4 by callers
  const halves = text.split('::')
  if (halves.length > 2) return null
  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const missing = 8 - head.length - tail.length
  if (halves.length === 1 ? head.length !== 8 : missing < 1) return null
  const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...tail]
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null
  let value = 0n
  for (const group of groups.slice(0, 4)) value = (value << 16n) | BigInt(parseInt(group, 16))
  return value
}

/** "2408:8000::/20" → { start, end } as BigInt over the first 64 bits; longer prefixes widen to /64. */
export function parseV6Prefix(prefix) {
  const [addr, lenText] = prefix.split('/')
  const len = Math.min(64, Number(lenText))
  const high = ipv6High64(addr)
  if (high === null || !(len >= 0)) return null
  const size = 1n << BigInt(64 - len)
  const start = high - (high % size)
  return { start, end: start + size - 1n, len }
}

/**
 * Flattens prefixes ({ start, end, len, asn }) into sorted, non-overlapping
 * { start, end, asn } ranges. CIDR blocks are either nested or disjoint, so a
 * stack sweep in (start, len) order gives every address to its most specific
 * covering prefix; adjacent ranges of the same AS are merged. Works for Number
 * and BigInt bounds alike (`one` is 1 or 1n).
 */
export function flattenPrefixes(prefixes, one) {
  const items = [...prefixes].sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.len - b.len))
  const out = []
  const emit = (start, end, asn) => {
    if (start > end) return
    const last = out[out.length - 1]
    if (last && last.asn === asn && last.end + one === start) last.end = end
    else out.push({ start, end, asn })
  }
  const stack = []
  let cursor
  for (const p of items) {
    while (stack.length && stack[stack.length - 1].end < p.start) {
      const top = stack.pop()
      emit(cursor, top.end, top.asn)
      cursor = top.end + one
    }
    if (stack.length) emit(cursor, p.start - one, stack[stack.length - 1].asn)
    // A block nested inside the one on top of the stack but ending at the same
    // address, or a duplicate, still sits inside it: fine for the sweep.
    cursor = p.start
    stack.push(p)
  }
  while (stack.length) {
    const top = stack.pop()
    emit(cursor, top.end, top.asn)
    cursor = top.end + one
  }
  return out
}

/** Packs ranges into bytes: v4 records are start u32, end u32, AS index u8; v6 the same with u64 bounds. */
export function packRanges(ranges, asnIndex, v6) {
  const width = v6 ? 17 : 9
  const bytes = new Uint8Array(ranges.length * width)
  const view = new DataView(bytes.buffer)
  ranges.forEach((r, i) => {
    const at = i * width
    if (v6) {
      view.setBigUint64(at, r.start)
      view.setBigUint64(at + 8, r.end)
      view.setUint8(at + 16, asnIndex.get(r.asn))
    } else {
      view.setUint32(at, r.start)
      view.setUint32(at + 4, r.end)
      view.setUint8(at + 8, asnIndex.get(r.asn))
    }
  })
  return bytes
}
