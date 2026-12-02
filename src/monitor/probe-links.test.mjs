import test from 'node:test'
import assert from 'node:assert/strict'
import { buildProbeLinks, probeTargetCoords, probeTargets } from './probe-links.ts'
import { DOWN_CSS, UNKNOWN_CSS, latencyCss, latencyTier } from './latency-palette.ts'

const row = (label, current_ms, over = {}) => ({
  key: label, label, current_ms, loss_pct: 0,
  buckets: [{ ms: current_ms, loss: 0 }],
  ...over,
})

const station = (id, ping, over = {}) => ({
  id, coords: [139.7, 35.7], online: true, virtual: false,
  server: { ping },
  ...over,
})

const firstThree = (series) => (series ?? []).slice(0, 3)

test('latency classes run good to poor; no reading and offline share the neutral grey', () => {
  assert.equal(latencyTier(30).label, '<100')
  assert.equal(latencyTier(120).label, '100–180')
  assert.equal(latencyTier(900).label, '260+')
  assert.equal(latencyTier(0), null)
  assert.equal(latencyCss(undefined), UNKNOWN_CSS)
  assert.equal(latencyCss(30, false), DOWN_CSS)
})

test('a probe is placed by the city in its name, else by its carrier', () => {
  assert.deepEqual(probeTargetCoords(row('广东移动', 1)), [113.26, 23.13])
  assert.deepEqual(probeTargetCoords(row('浙江电信', 1)), [120.15, 30.27])
  assert.deepEqual(probeTargetCoords(row('电信', 1)), [121.47, 31.23])
  assert.deepEqual(probeTargetCoords(row('CU', 1, { isp: 'unicom' })), [116.4, 39.9])
  assert.equal(probeTargetCoords(row('Cloudflare', 1)), undefined)
})

test('one line per placeable probe, coloured by its latest latency', () => {
  const links = buildProbeLinks([station('a', [row('上海电信', 42), row('北京联通', 180), row('Cloudflare', 3)])], firstThree)
  assert.equal(links.length, 2)
  assert.deepEqual(links.map((l) => l.probe), ['上海电信', '北京联通'])
  assert.equal(links[0].css, latencyCss(42))
  assert.equal(links[1].css, latencyCss(180))
  assert.deepEqual(links[0].to, [139.7, 35.7])
})

test('two probes in one city draw one line; timed-out probes and offline nodes draw as down', () => {
  const links = buildProbeLinks([
    station('a', [row('上海电信', 40), row('上海联通', 50)]),
    station('b', [row('北京联通', 0, { buckets: [{ ms: 0, loss: 100 }] })]),
    station('c', [row('广州移动', 60)], { online: false }),
  ], firstThree)
  assert.equal(links.filter((l) => l.stationId === 'a').length, 1)
  const b = links.find((l) => l.stationId === 'b')
  assert.equal(b.online, false)
  assert.equal(b.ms, 0)
  assert.equal(b.css, DOWN_CSS)
  assert.equal(links.find((l) => l.stationId === 'c').css, DOWN_CSS)
})

test('virtual stations and stations without a server draw nothing', () => {
  const links = buildProbeLinks([
    station('v', [row('上海电信', 40)], { virtual: true }),
    { id: 'n', coords: [0, 0], online: true },
  ], firstThree)
  assert.equal(links.length, 0)
})

test('probe targets group lines by place and carry the probe names', () => {
  const links = buildProbeLinks([
    station('a', [row('电信', 40), row('北京联通', 60)]),
    station('b', [row('电信', 90)], { coords: [103.8, 1.35] }),
  ], firstThree)
  const targets = probeTargets(links)
  assert.equal(targets.length, 2)
  assert.deepEqual(targets.map((t) => t.label).sort(), ['北京联通', '电信'])
  assert.deepEqual(targets.find((t) => t.label === '电信').at, [121.47, 31.23])
})