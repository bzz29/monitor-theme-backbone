// Names the carrier behind a visitor's address from the built-in table of
// Chinese carriers' announced ranges (src/monitor/carrier-table.json, built by
// scripts/carrier-table.mjs). Runs entirely in the browser: the address is
// never sent anywhere. Addresses outside those carriers are not found.

export type CarrierTable = {
  generated: string
  asns: number[]
  names: string[]
  v4: string
  v6: string
}

export type DecodedTable = {
  generated: string
  asns: number[]
  names: string[]
  v4: DataView
  v6: DataView
}

export type CarrierMatch = { asn: number; isp: string }

function base64Bytes(text: string): DataView {
  const raw = atob(text)
  const bytes = new Uint8Array(raw.length)
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i)
  return new DataView(bytes.buffer)
}

export function decodeTable(table: CarrierTable): DecodedTable {
  return { generated: table.generated, asns: table.asns, names: table.names, v4: base64Bytes(table.v4), v6: base64Bytes(table.v6) }
}

/** "1.2.3.4" → 0x01020304, or null. Also takes the IPv4-mapped IPv6 form "::ffff:1.2.3.4". */
export function parseIPv4(address: string): number | null {
  const text = address.trim().replace(/^::ffff:/i, '')
  const parts = text.split('.')
  if (parts.length !== 4) return null
  let value = 0
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null
    const n = Number(part)
    if (n > 255) return null
    value = value * 256 + n
  }
  return value
}

/** First 64 bits of an IPv6 address, or null. */
export function parseIPv6High64(address: string): bigint | null {
  const text = address.trim().toLowerCase().replace(/%.*$/, '')
  if (text.includes('.')) return null
  const halves = text.split('::')
  if (halves.length > 2) return null
  const head = halves[0] ? halves[0].split(':') : []
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const missing = 8 - head.length - tail.length
  if (halves.length === 1 ? head.length !== 8 : missing < 1) return null
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill('0'), ...tail]
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null
  let value = 0n
  for (const group of groups.slice(0, 4)) value = (value << 16n) | BigInt(parseInt(group, 16))
  return value
}

type Layout<T> = { width: number; start: (view: DataView, at: number) => T; end: (view: DataView, at: number) => T; index: number }

// Record layouts written by scripts/carrier-table-lib.mjs `packRanges`.
const V4: Layout<number> = { width: 9, start: (v, at) => v.getUint32(at), end: (v, at) => v.getUint32(at + 4), index: 8 }
const V6: Layout<bigint> = { width: 17, start: (v, at) => v.getBigUint64(at), end: (v, at) => v.getBigUint64(at + 8), index: 16 }

/** Binary search over sorted, non-overlapping [start, end] records; the AS index of the one holding `key`. */
function search<T extends number | bigint>(view: DataView, layout: Layout<T>, key: T): number | null {
  let lo = 0
  let hi = Math.floor(view.byteLength / layout.width) - 1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    const at = mid * layout.width
    if (key < layout.start(view, at)) hi = mid - 1
    else if (key > layout.end(view, at)) lo = mid + 1
    else return view.getUint8(at + layout.index)
  }
  return null
}

export function lookupIn(table: DecodedTable, address: string): CarrierMatch | null {
  const v4 = parseIPv4(address)
  let index: number | null = null
  if (v4 !== null) {
    index = search(table.v4, V4, v4)
  } else {
    const v6 = parseIPv6High64(address)
    if (v6 !== null) index = search(table.v6, V6, v6)
  }
  if (index === null || index >= table.asns.length) return null
  return { asn: table.asns[index], isp: table.names[index] }
}

let loading: Promise<DecodedTable | null> | undefined

/** The table is a lazy chunk (~120 KiB), fetched from the hub the first time a visitor is looked up. */
export function lookupCarrier(address: string): Promise<CarrierMatch | null> {
  loading ??= import('./carrier-table.json')
    .then((module) => decodeTable(module.default as CarrierTable))
    .catch(() => {
      loading = undefined
      return null
    })
  return loading.then((table) => (table ? lookupIn(table, address) : null))
}
