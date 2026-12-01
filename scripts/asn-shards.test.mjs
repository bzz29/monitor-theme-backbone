import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { asName, encodeShard, segmentsOf, shard } from './asn-shards-lib.mjs'
import { asnAt, decodeShard, nameIn } from '../src/monitor/asn-lookup.ts'
import { parseIPv4, parseIPv6High64 } from '../src/monitor/carrier-lookup.ts'

const ip = (text) => parseIPv4(text)

/** What lookupGlobal does in the browser, over shards held in memory. */
function lookupIn(built, address) {
  const v4 = parseIPv4(address)
  const key = v4 !== null ? BigInt(v4) : parseIPv6High64(address)
  const shardKey = v4 !== null ? Math.floor(v4 / 2 ** 24) : Number(key >> 48n)
  const records = built.shards.get(shardKey)
  if (!records) return null
  const base = built.baseOf(shardKey)
  return asnAt(decodeShard(encodeShard(records, base), BigInt(base)), key)
}

test('segments cover gaps, merge neighbours and survive the shard round trip', () => {
  const rows = [
    { start: ip('1.0.0.0'), end: ip('1.0.0.255'), asn: 13335 },
    { start: ip('1.0.1.0'), end: ip('1.0.3.255'), asn: 13335 }, // adjacent, same AS
    { start: ip('1.0.8.0'), end: ip('1.0.15.255'), asn: 4134 }, // after a gap
    { start: ip('1.255.255.0'), end: ip('2.0.1.255'), asn: 777 }, // runs into the next shard
  ]
  const segments = segmentsOf(rows, 1)
  assert.deepEqual(segments.map((s) => s.asn), [13335, 0, 4134, 0, 777, 0])
  const built = shard(segments, 32, 8)
  assert.deepEqual([...built.shards.keys()], [1, 2])
  assert.equal(lookupIn(built, '1.0.2.9'), 13335)
  assert.equal(lookupIn(built, '1.0.5.1'), null)
  assert.equal(lookupIn(built, '1.0.9.1'), 4134)
  assert.equal(lookupIn(built, '1.0.16.0'), null)
  assert.equal(lookupIn(built, '1.255.255.9'), 777)
  assert.equal(lookupIn(built, '2.0.0.1'), 777) // restated at shard 2's base
  assert.equal(lookupIn(built, '2.0.2.0'), null)
  assert.equal(lookupIn(built, '3.0.0.1'), null) // no shard
})

test('IPv6 shards by the first 16 bits', () => {
  const p = (text) => parseIPv6High64(text)
  const rows = [
    { start: p('2001:db8::'), end: p('2001:db8:ffff:ffff::'), asn: 64500 },
    { start: p('2001:db8:1::'), end: p('2001:db8:1::'), asn: 1 }, // narrower row collapsing inside: skipped
    { start: p('2400:cb00::'), end: p('2400:cb00:ffff:ffff::'), asn: 13335 },
  ]
  const built = shard(segmentsOf(rows, 1n), 64, 16)
  assert.equal(lookupIn(built, '2001:db8:1234::1'), 64500)
  assert.equal(lookupIn(built, '2400:cb00:2049::1'), 13335)
  assert.equal(lookupIn(built, '2400:cb01::1'), null)
})

test('AS names keep the organisation, not an address', () => {
  assert.equal(asName('CLOUDFLARENET - Cloudflare, Inc.'), 'Cloudflare, Inc.')
  assert.equal(asName('CHINANET-BACKBONE - No.31,Jin-rong Street'), 'CHINANET-BACKBONE')
  assert.equal(asName('ASN852 - TELUS Communications Inc.'), 'TELUS Communications Inc.')
  assert.equal(asName('Not routed'), 'Not routed')
  assert.equal(nameIn('13335\tCloudflare, Inc.\n15169\tGoogle LLC', 15169), 'Google LLC')
  assert.equal(nameIn('13335\tCloudflare, Inc.', 1), null)
})

// Against the generated table, when `npm run asn` has been run (CI always does).
const dir = new URL('../public/asn/', import.meta.url)
test('the generated global table names well-known networks', { skip: !existsSync(new URL('index.json', dir)) }, () => {
  const index = JSON.parse(readFileSync(new URL('index.json', dir), 'utf8'))
  const read = (rel) => gunzipSync(readFileSync(new URL(rel, dir)))
  const look = (address) => {
    const v4 = parseIPv4(address)
    const key = v4 !== null ? BigInt(v4) : parseIPv6High64(address)
    const shardKey = v4 !== null ? Math.floor(v4 / 2 ** 24) : Number(key >> 48n).toString(16)
    const base = v4 !== null ? BigInt(shardKey) << 24n : BigInt(`0x${shardKey}`) << 48n
    const asn = asnAt(decodeShard(read(`${v4 !== null ? 'v4' : 'v6'}/${shardKey}.bin`), base), key)
    return asn ? { asn, name: nameIn(read(`names/${asn % index.nameShards}.bin`).toString('utf8'), asn) } : null
  }
  assert.equal(look('1.1.1.1')?.asn, 13335)
  assert.match(look('1.1.1.1')?.name ?? '', /cloudflare/i)
  assert.equal(look('8.8.8.8')?.asn, 15169)
  assert.equal(look('2606:4700::1111')?.asn, 13335)
  assert.equal(look('2001:4860:4860::8888')?.asn, 15169)
  assert.equal(look('202.97.33.1')?.asn, 4134)
})
