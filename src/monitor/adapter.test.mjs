import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { expiryTimestamp, monthlyPrice } from '../renewal.ts'
import { addMoney, formatTotals, money } from '../money.ts'
import { formatBytes, trafficBase } from '../traffic-units.ts'
import {
  buildPingSeries, buildSystemSeries, dailyFromHistory, dailyQuery, mergeSettings, nodeToday, parseCfTrace, sumDaily, parseLines, parseLocation,
  pointsFor, rangeSpec, renewalCycle, toProbePayload, DEFAULT_SETTINGS,
} from './adapter.ts'

const node = (over = {}) => ({
  id: 1, name: 'HK-1', sort: 0, online: true, country: 'hk', last_seen: 1_800_000_000,
  metrics: {
    uptime: 3600, cpu: 12.34, load: [0.1, 0.2, 0.3], mem_total: 1000, mem_used: 400, swap_total: 0, swap_used: 0,
    disk_total: 5000, disk_used: 1000, net_rx: 2000, net_tx: 1000, total_rx: 9, total_tx: 8, month_rx: 7, month_tx: 6,
    tcp: 10, udp: 2, procs: 90,
  },
  os: 'Debian', kernel: '6.1', arch: 'x86_64', virt: 'kvm', cpu_name: 'EPYC', cpu_cores: 2,
  mem_total: 1000, swap_total: 0, disk_total: 5000, price: 10, currency: '$', billing_cycle: 'monthly',
  expires_at: '2027-01-01', traffic_limit: 0, total_rx: 9, total_tx: 8, month_rx: 7, month_tx: 6, month_used: 13,
  day_rx: 3, day_tx: 4,
  ...over,
})

test('settings merge keeps defaults for missing or mistyped values', () => {
  const s = mergeSettings({ color_mode: 'light', ping_refresh_seconds: '90', visitor_trace: false, ping_isp: 5 })
  assert.equal(s.color_mode, 'light')
  assert.equal(s.ping_refresh_seconds, DEFAULT_SETTINGS.ping_refresh_seconds)
  assert.equal(s.visitor_trace, false)
  assert.equal(s.ping_isp, '')
  assert.equal(mergeSettings({ ping_refresh_seconds: 5 }).ping_refresh_seconds, 30)
  assert.deepEqual(mergeSettings(null), DEFAULT_SETTINGS)
})

test('the defaults in code are the ones theme.json declares', () => {
  // The hub stores only the values an operator changed; the theme fills in the
  // rest from its own defaults, so the two lists must agree.
  const manifest = JSON.parse(readFileSync(new URL('../../theme.json', import.meta.url), 'utf8'))
  const declared = Object.fromEntries(manifest.config.filter((f) => f.key).map((f) => [f.key, f.default]))
  assert.deepEqual(declared, { ...DEFAULT_SETTINGS })
})

test('a report missing figures gives no NaN', () => {
  const s = toProbePayload([node({ metrics: { uptime: 5, load: [1, 1, 1] } })], undefined, DEFAULT_SETTINGS, new Map()).servers[0]
  assert.equal(s.cpu_pct, undefined)
  assert.equal(s.mem_used, undefined)
  assert.equal(s.upload_speed, 0)
  assert.equal(s.mem_total, 1000)
})

test('offline-since follows the hub clock when it is given', () => {
  const offline = node({ online: false, metrics: null, last_seen: 1_000, last_seen_ago: 120 })
  const s = toProbePayload([offline], undefined, DEFAULT_SETTINGS, new Map()).servers[0]
  assert.ok(Math.abs(Date.parse(s.last_seen) - (Date.now() - 120_000)) < 5_000)
})

test('expiry days come from the hub calendar', () => {
  const day = 86_400_000
  const now = Date.UTC(2026, 11, 1, 23, 30)
  // The UI's own arithmetic. On the day itself Math.ceil gives -0, which its `=== 0` reads as "today".
  const days = (server) => Math.ceil((expiryTimestamp(server, now) - now) / day)
  assert.ok(days({ expires_at: '2026-12-01', expires_in_days: 0 }) === 0)
  assert.equal(days({ expires_at: '2027-03-01', expires_in_days: 90 }), 90)
  assert.equal(days({ expires_at: '2026-11-28', expires_in_days: -3 }), -3)
  assert.equal(expiryTimestamp({ expires_at: '2027-03-01', expires_in_days: 9, renewal_cycle: 'permanent' }, now), undefined)
  const s = toProbePayload([node({ expires_at: '2027-03-01', expires_in: 90 })], undefined, DEFAULT_SETTINGS, new Map()).servers[0]
  assert.equal(s.expires_in_days, 90)
})

test("every range's hub step divides its UI bucket", () => {
  for (const range of ['1h', '6h', '24h', '3d', '7d', '14d', '30d']) {
    const spec = rangeSpec(range)
    const points = pointsFor(spec)
    assert.ok(points >= 60 && points <= 1440, `${range}: ${points} points`)
    // The hub's own arithmetic (api.rs `span`).
    const unit = spec.hours > 7 * 24 ? 3600 : 60
    const step = unit * Math.max(1, Math.ceil((spec.hours * 3600) / unit / points))
    assert.equal(spec.bucketSec % step, 0, `${range}: step ${step} vs bucket ${spec.bucketSec}`)
  }
})

test('money stays in the currency the panel set, totalled per currency', () => {
  assert.deepEqual(monthlyPrice({ renewal_price: 60, renewal_currency: 'USD', renewal_cycle: 'year' }), { value: 5, currency: 'USD' })
  assert.equal(monthlyPrice({ renewal_price: 60, renewal_currency: 'USD', renewal_cycle: 'permanent' }), null)
  const totals = new Map()
  addMoney(totals, 'usd', 5)
  addMoney(totals, 'USD', 13)
  addMoney(totals, 'CNY', 30)
  addMoney(totals, 'HKD', 0)
  assert.equal(formatTotals(totals), `${money(30, 'CNY', 0)} · ${money(18, 'USD', 0)}`)
  assert.equal(formatTotals(new Map()), null)
  assert.equal(money(18, 'USD', 0), 'US$18')
  assert.equal(money(30, 'CNY', 0), '¥30')
  // A hub before 1.3.1 could hold a code Intl rejects.
  assert.equal(money(1.5, '$$', 2), '$$ 1.50')
})

test('monitor-only fields reach the UI: traffic unit, virtualisation, swap, processes, group', () => {
  const s = toProbePayload([node({ traffic_base: 1000, group: ' 亚太 ', metrics: { ...node().metrics, swap_used: 5, swap_total: 10, procs: 90 } })], undefined, DEFAULT_SETTINGS, new Map()).servers[0]
  assert.equal(s.traffic_base, 1000)
  assert.equal(s.virt, 'kvm')
  assert.equal(s.swap_used, 5)
  assert.equal(s.swap_total, 10)
  assert.equal(s.procs, 90)
  assert.equal(s.group, '亚太')
  assert.equal(toProbePayload([node({ group: '' })], undefined, DEFAULT_SETTINGS, new Map()).servers[0].group, undefined)
  assert.equal(toProbePayload([node()], undefined, DEFAULT_SETTINGS, new Map()).servers[0].traffic_base, 1024)
})

test('traffic is written in the provider unit', () => {
  assert.equal(formatBytes(1e12, 1000), '1.00 TB')
  assert.equal(formatBytes(1e12, 1024), '931 GB')
  assert.equal(formatBytes(0), '0 B')
  assert.equal(trafficBase({ traffic_base: 1000 }), 1000)
  assert.equal(trafficBase({}), 1024)
})

test('daily traffic is rebuilt from rate history, by local calendar day', () => {
  const at = (y, m, d, h) => Math.floor(new Date(y, m - 1, d, h).getTime() / 1000)
  const days = dailyFromHistory({
    step: 3600,
    metrics: [
      { ts: at(2026, 11, 30, 22), net_rx: 1000, net_tx: 500, minutes: 60 },
      { ts: at(2026, 11, 30, 23), net_rx: 1000, net_tx: 500 }, // no minutes: the whole step
      { ts: at(2026, 12, 1, 0), net_rx: 2000, net_tx: 0, minutes: 30 }, // the bucket in progress
    ],
  })
  assert.deepEqual(days, [
    { date: '2026-11-30', uplink: 500 * 7200, downlink: 1000 * 7200, total: 1500 * 7200 },
    { date: '2026-12-01', uplink: 0, downlink: 2000 * 1800, total: 2000 * 1800 },
  ])
  assert.deepEqual(sumDaily([days, days.slice(1)]).map((r) => r.total), [1500 * 7200, 2 * 2000 * 1800])
  // From local midnight: whole hours of today (10 h 15 min → 10, the hub aligns the
  // window's start down to the hour, landing on midnight) plus whole days, hourly.
  const morning = new Date(2026, 11, 1, 10, 15)
  assert.equal(dailyQuery(7, morning), `hours=${6 * 24 + 10}&points=${6 * 24 + 10}&series=metrics`)
  assert.equal(dailyQuery(30, morning), `hours=${29 * 24 + 10}&points=${29 * 24 + 10}&series=metrics`)
  assert.equal(dailyQuery(1, new Date(2026, 11, 1, 0, 20)), 'hours=1&points=1&series=metrics')
})

test('parseLines reads "key = value" lines case-insensitively', () => {
  const map = parseLines('# comment\nHK-1 = 香港\n\n东京＝139.69,35.69,Tokyo\nbad line\n=x')
  assert.equal(map.get('hk-1'), '香港')
  assert.equal(map.get('东京'), '139.69,35.69,Tokyo')
  assert.equal(map.size, 2)
})

test('parseLocation tells coordinates from city names', () => {
  assert.deepEqual(parseLocation('139.69,35.69,Tokyo'), { coords: [139.69, 35.69], city: 'Tokyo' })
  assert.deepEqual(parseLocation('-118.24, 34.05'), { coords: [-118.24, 34.05], city: undefined })
  assert.deepEqual(parseLocation('Los Angeles'), { city: 'Los Angeles' })
  assert.deepEqual(parseLocation('500,10'), { city: '500,10' })
})

test('billing cycles map onto the renewal cycles the UI knows', () => {
  assert.equal(renewalCycle('monthly'), 'month')
  assert.equal(renewalCycle('semiannual'), 'half_year')
  assert.equal(renewalCycle('once'), 'permanent')
  assert.equal(renewalCycle('3m'), 'quarter')
  assert.equal(renewalCycle('24m'), 'two_year')
  assert.equal(renewalCycle(''), undefined)
})

test('a monitor node becomes a probe server', () => {
  const settings = mergeSettings({ node_locations: 'hk-1 = 114.1,22.3,Kowloon', node_lines: 'HK-1 = CN2 GIA' })
  const payload = toProbePayload([node()], { site_name: '我的探针', history_days: 30 }, settings, new Map())
  assert.equal(payload.title, '我的探针')
  assert.equal(payload.history_days, 30)
  const s = payload.servers[0]
  assert.equal(s.region_country, 'HK')
  assert.equal(s.region, '🇭🇰')
  assert.equal(s.cpu_pct, 12.3)
  assert.equal(s.loadavg, '0.10 0.20 0.30')
  assert.equal(s.upload_speed, 1000)
  assert.equal(s.download_speed, 2000)
  assert.equal(s.traffic_used, 13)
  assert.equal(s.traffic_limit, undefined)
  assert.equal(s.renewal_currency, 'USD')
  assert.equal(s.renewal_cycle, 'month')
  assert.equal(s.provider_name, 'CN2 GIA')
  assert.deepEqual(s.geo_override, { coords: [114.1, 22.3], city: 'Kowloon' })
  assert.equal(s.daily_traffic[0].total, 7)
  assert.equal(s.last_seen, undefined)
})

test("today's traffic is dated by the hub's calendar when expiry tells it", () => {
  assert.equal(nodeToday({ expires_at: '2027-03-01', expires_in: 90 }), '2026-12-01')
  assert.equal(nodeToday({ expires_at: '2026-11-30', expires_in: -1 }), '2026-12-01')
  const local = new Date(2026, 5, 7, 23, 59)
  assert.equal(nodeToday({ expires_at: null, expires_in: null }, local), '2026-06-07')
  assert.equal(nodeToday({ expires_at: '2027-03-01' }, local), '2026-06-07')
})

test('offline nodes drop their latency', () => {
  const ping = new Map([[3, [{ label: 'x', current_ms: 9, loss_pct: 0, buckets: [] }]]])
  const payload = toProbePayload([node({ id: 3, online: false, metrics: null })], undefined, DEFAULT_SETTINGS, ping)
  assert.equal(payload.servers[0].ping, undefined)
})

test('offline nodes carry last_seen and zero speed; order follows sort then id', () => {
  const payload = toProbePayload(
    [node({ id: 2, sort: 1, name: 'B' }), node({ id: 3, sort: 0, name: 'A', online: false, metrics: null })],
    undefined, DEFAULT_SETTINGS, new Map(),
  )
  assert.deepEqual(payload.servers.map((s) => s.name), ['A', 'B'])
  assert.equal(payload.servers[0].upload_speed, 0)
  assert.equal(payload.servers[0].last_seen, new Date(1_800_000_000 * 1000).toISOString())
  assert.equal(payload.title, 'Monitor')
  assert.equal(payload.history_days, 7)
})

test('ping rows are re-bucketed onto the UI grid', () => {
  const now = 1_800_000_000 - (1_800_000_000 % 300) + 10
  const end = now - (now % 300)
  const history = {
    probes: { 7: '上海电信', 9: 'Cloudflare' },
    loss: { 9: 25 },
    ping: [
      { task_id: 7, ts: end - 60, latency: 40 },
      { task_id: 7, ts: end - 120, latency: 60 },
      { task_id: 9, ts: end - 60, latency: null },
      { task_id: 9, ts: end - 360, latency: 5, loss: 0 },
    ],
  }
  const series = buildPingSeries(history, { hours: 1, bucketSec: 300 }, parseLines('cloudflare = 联通'), now)
  assert.equal(series.length, 2)
  const [ct, cf] = series
  assert.equal(ct.label, '上海电信')
  assert.equal(ct.isp, 'telecom')
  assert.equal(ct.buckets.length, 12)
  // Both samples fall into the bucket before the current one.
  assert.deepEqual(ct.buckets[10], { ms: 50, loss: 0 })
  assert.equal(ct.current_ms, 40)
  assert.equal(cf.isp, 'unicom')
  assert.equal(cf.loss_pct, 25)
  assert.deepEqual(cf.buckets[10], { ms: 0, loss: 100 })
})

test('system history maps onto the chart keys', () => {
  const series = buildSystemSeries({ metrics: [{ ts: 100, cpu: 5, mem_used: 10, disk_used: 20, net_rx: 1, net_tx: 2, tcp: 3, udp: 4 }] }, node())
  assert.deepEqual(series.cpu_pct, [{ t: 100, value: 5 }])
  assert.deepEqual(series.mem_total, [{ t: 100, value: 1000 }])
  assert.deepEqual(series.upload_speed, [{ t: 100, value: 2 }])
  assert.deepEqual(series.download_speed, [{ t: 100, value: 1 }])
})

test('ranges and point counts stay within what monitor accepts', () => {
  assert.deepEqual(rangeSpec('1h'), { hours: 1, bucketSec: 300 })
  assert.deepEqual(rangeSpec('30d'), { hours: 720, bucketSec: 21600 })
  assert.equal(pointsFor(rangeSpec('1h')), 60)
  assert.equal(pointsFor(rangeSpec('30d')), 120)
  assert.equal(pointsFor(rangeSpec('24h')), 96)
  assert.equal(pointsFor({ hours: 24, bucketSec: 30 }), 1440)
})

test('cdn-cgi/trace parses; an HTML fallback page does not', () => {
  const v = parseCfTrace('fl=1\nh=x\nip=203.0.113.9\nts=1\ncolo=HKG\nhttp=http/2\nloc=CN\ntls=TLSv1.3\n')
  assert.equal(v.ip, '203.0.113.9')
  assert.equal(v.colo, 'HKG')
  assert.equal(v.country, 'CN')
  assert.equal(v.http_protocol, 'HTTP/2')
  assert.equal(parseCfTrace('<!doctype html><html><body>hi</body></html>'), null)
})
