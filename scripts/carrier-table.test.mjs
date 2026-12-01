import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { flattenPrefixes, packRanges, parseV4Prefix, parseV6Prefix } from './carrier-table-lib.mjs'
import { decodeTable, lookupIn, parseIPv4, parseIPv6High64 } from '../src/monitor/carrier-lookup.ts'

const v4 = (prefix, asn) => ({ ...parseV4Prefix(prefix), asn })
const ip = (text) => parseIPv4(text)
const table = (prefixes) => {
  const ranges = flattenPrefixes(prefixes, 1)
  const asns = [...new Set(prefixes.map((p) => p.asn))]
  const bytes = packRanges(ranges, new Map(asns.map((a, i) => [a, i])), false)
  return {
    ranges,
    decoded: decodeTable({ generated: 'test', asns, names: asns.map((a) => `AS${a}`), v4: Buffer.from(bytes).toString('base64'), v6: '' }),
  }
}

test('prefixes parse and align', () => {
  assert.deepEqual(parseV4Prefix('10.0.0.0/8'), { start: ip('10.0.0.0'), end: ip('10.255.255.255'), len: 8 })
  assert.deepEqual(parseV4Prefix('10.1.2.3/24'), { start: ip('10.1.2.0'), end: ip('10.1.2.255'), len: 24 })
  assert.equal(parseV4Prefix('300.0.0.0/8'), null)
  const six = parseV6Prefix('2408:8000::/20')
  assert.equal(six.start, parseIPv6High64('2408:8000::'))
  assert.equal(six.end, parseIPv6High64('2408:8fff:ffff:ffff::'))
  assert.equal(parseIPv6High64('2001:db8::1'), 0x20010db800000000n)
  assert.equal(parseIPv6High64('::'), 0n)
  assert.equal(parseIPv6High64('nope'), null)
  assert.equal(parseIPv4('::ffff:1.2.3.4'), 0x01020304)
})

test('the most specific prefix wins and same-AS neighbours merge', () => {
  const { ranges, decoded } = table([
    v4('10.0.0.0/8', 4134),
    v4('10.1.0.0/16', 4809), // a CN2 block inside a 163 one
    v4('10.1.2.0/24', 4134), // and a 163 block back inside that
    v4('11.0.0.0/9', 9808),
    v4('11.128.0.0/9', 9808), // adjacent, same AS: one range
  ])
  assert.deepEqual(ranges.map((r) => r.asn), [4134, 4809, 4134, 4809, 4134, 9808])
  const asn = (text) => lookupIn(decoded, text)?.asn ?? null
  assert.equal(asn('10.0.0.1'), 4134)
  assert.equal(asn('10.1.0.1'), 4809)
  assert.equal(asn('10.1.2.200'), 4134)
  assert.equal(asn('10.1.3.0'), 4809)
  assert.equal(asn('10.2.0.0'), 4134)
  assert.equal(asn('11.200.0.1'), 9808)
  assert.equal(asn('12.0.0.1'), null)
  assert.equal(asn('9.255.255.255'), null)
  assert.equal(ranges.filter((r) => r.asn === 9808).length, 1)
})

test('the generated table names well-known carrier addresses', () => {
  const generated = JSON.parse(readFileSync(new URL('../src/monitor/carrier-table.json', import.meta.url), 'utf8'))
  const decoded = decodeTable(generated)
  const name = (text) => lookupIn(decoded, text)?.isp ?? null
  // Long-standing announced blocks of each carrier (checked against RIPEstat).
  // CI regenerates the table before testing, so only blocks stable for years are named here.
  assert.match(name('202.97.33.1'), /电信/) // ChinaNet 163 backbone, 202.97.32.0/19
  // CN2's own backbone (59.43/16) is not announced; its customer blocks are.
  const cn2 = generated.asns.indexOf(4809)
  let cn2Ranges = 0
  for (let at = 8; at < decoded.v4.byteLength; at += 9) if (decoded.v4.getUint8(at) === cn2) cn2Ranges++
  assert.ok(cn2Ranges >= 20, `CN2 IPv4 ranges: ${cn2Ranges}`)
  assert.match(name('219.158.1.1'), /联通/) // China169 backbone
  assert.match(name('221.183.1.1'), /移动/) // CMNET backbone
  assert.equal(name('166.111.4.100'), '中国教育网') // CERNET (Tsinghua)
  assert.match(name('240e:3b7::1'), /电信/)
  assert.match(name('2408:8456::1'), /联通/)
  assert.match(name('2409:8a1e::1'), /移动/)
  // Not Chinese carriers.
  assert.equal(name('1.1.1.1'), null)
  assert.equal(name('8.8.8.8'), null)
  assert.equal(name('2606:4700::1111'), null)
})
