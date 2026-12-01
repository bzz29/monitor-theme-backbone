// Pure conversion from monitor's public API to the ProbePayload shape the
// Backbone UI was written against. No I/O here, so it runs under `node --test`.
import type { ProbeBucket, ProbePayload, ProbePingSeries, ProbeServer } from '../types.ts'
import type { MonitorHistory, MonitorMe, MonitorNode, ThemeSettings } from './types.ts'

export const DEFAULT_SETTINGS: ThemeSettings = {
  site_title: '',
  color_mode: 'dark',
  network_speed_unit: 'bits',
  node_locations: '',
  node_lines: '',
  ping_isp: '',
  ping_refresh_seconds: 60,
  visitor_trace: true,
}

/** The operator's saved values over the defaults; a value of the wrong type counts as unsaved. */
export function mergeSettings(saved: unknown): ThemeSettings {
  const source = saved && typeof saved === 'object' ? (saved as Record<string, unknown>) : {}
  const out = { ...DEFAULT_SETTINGS } as Record<string, unknown>
  for (const [key, fallback] of Object.entries(DEFAULT_SETTINGS)) {
    if (typeof source[key] === typeof fallback) out[key] = source[key]
  }
  const settings = out as ThemeSettings
  if (settings.color_mode !== 'light') settings.color_mode = 'dark'
  if (settings.network_speed_unit !== 'bytes') settings.network_speed_unit = 'bits'
  const refresh = Number(settings.ping_refresh_seconds)
  settings.ping_refresh_seconds = Number.isFinite(refresh) ? Math.min(600, Math.max(30, refresh)) : 60
  return settings
}

/** "key = value" per line; full-width ＝ and ： accepted, blank lines and # comments skipped. Keys compare case-insensitively. */
export function parseLines(text: string): Map<string, string> {
  const map = new Map<string, string>()
  for (const raw of (text || '').split(/\r?\n/)) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const at = line.search(/[=＝]/)
    if (at <= 0) continue
    const key = line.slice(0, at).trim().toLowerCase()
    const value = line.slice(at + 1).trim()
    if (key && value) map.set(key, value)
  }
  return map
}

export type LocationOverride = { city?: string; coords?: [number, number] }

/** "139.69,35.69,Tokyo" → coordinates (lon, lat) and an optional label; anything else is a city name. */
export function parseLocation(value: string): LocationOverride {
  const parts = value.split(/[,，]/).map((part) => part.trim())
  const lon = Number(parts[0])
  const lat = Number(parts[1])
  if (parts.length >= 2 && parts[0] !== '' && parts[1] !== '' && Number.isFinite(lon) && Number.isFinite(lat)
    && Math.abs(lon) <= 180 && Math.abs(lat) <= 90) {
    return { coords: [lon, lat], city: parts.slice(2).join(',').trim() || undefined }
  }
  return { city: value.trim() }
}

export type Isp = 'telecom' | 'unicom' | 'mobile'

export function normalizeIsp(value: string): Isp | undefined {
  const s = value.trim().toLowerCase()
  if (/电信|telecom|^ct$|189|cn2|163/.test(s)) return 'telecom'
  if (/联通|unicom|^cu$|10010|9929|4837|169/.test(s)) return 'unicom'
  if (/移动|mobile|^cm$|10086|cmi/.test(s)) return 'mobile'
  return undefined
}

export function inferPingIsp(label: string): Isp | undefined {
  const s = label.toLowerCase()
  if (/电信|telecom|189|\bct\b|cn2/.test(s)) return 'telecom'
  if (/联通|unicom|10010|\bcu\b|9929|4837/.test(s)) return 'unicom'
  if (/移动|mobile|10086|\bcm\b|cmi/.test(s)) return 'mobile'
  return undefined
}

export function countryFlag(code?: string): string {
  const c = (code || '').trim().toUpperCase()
  if (!/^[A-Z]{2}$/.test(c)) return ''
  return String.fromCodePoint(0x1f1e6 + c.charCodeAt(0) - 65, 0x1f1e6 + c.charCodeAt(1) - 65)
}

export function renewalCycle(cycle?: string): ProbeServer['renewal_cycle'] {
  const s = (cycle || '').trim().toLowerCase()
  switch (s) {
    case 'monthly': return 'month'
    case 'quarterly': return 'quarter'
    case 'semiannual': return 'half_year'
    case 'yearly': return 'year'
    case 'biennial': return 'two_year'
    case 'triennial': return 'three_year'
    case 'once': return 'permanent'
  }
  const months = /^(\d+)m$/.exec(s)
  if (!months) return undefined
  const n = Number(months[1])
  if (n <= 1) return 'month'
  if (n <= 3) return 'quarter'
  if (n <= 6) return 'half_year'
  if (n <= 12) return 'year'
  if (n <= 24) return 'two_year'
  if (n <= 36) return 'three_year'
  return 'five_year'
}

export function normalizeCurrency(raw?: string): string | undefined {
  const s = (raw || '').trim()
  if (!s) return undefined
  if (s === '$' || /^usd$/i.test(s)) return 'USD'
  if (s === '¥' || s === '￥' || /^(cny|rmb)$/i.test(s)) return 'CNY'
  if (s === '€' || /^eur$/i.test(s)) return 'EUR'
  if (s === '£' || /^gbp$/i.test(s)) return 'GBP'
  return s.toUpperCase()
}

function trafficStatsMode(mode?: string): ProbeServer['traffic_stats_mode'] {
  const s = (mode || '').toLowerCase()
  if (s === 'max') return 'max'
  if (/^(tx|out|up|upload)/.test(s)) return 'upload'
  if (/^(rx|in|down|download)/.test(s)) return 'download'
  return 'both'
}

function localDate(date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

/**
 * The date the hub counts day_rx / day_tx under. The hub keeps days in the
 * provider's time zone, which it does not publish, but it does publish
 * expires_in (days left, by that calendar) beside expires_at, so their
 * difference is the hub's today. Without an expiry date, the browser's date.
 */
export function nodeToday(node: Pick<MonitorNode, 'expires_at' | 'expires_in'>, now = new Date()): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(node.expires_at || '')
  if (match && typeof node.expires_in === 'number' && Number.isInteger(node.expires_in)) {
    const expiry = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
    return new Date(expiry - node.expires_in * 86_400_000).toISOString().slice(0, 10)
  }
  return localDate(now)
}

/** Hub order: the operator's sort, then id. The UI addresses servers by this index. */
export function orderNodes(nodes: MonitorNode[]): MonitorNode[] {
  return [...nodes].sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0) || a.id - b.id)
}

const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined

export type ServerContext = {
  locations: Map<string, string>
  lines: Map<string, string>
  ping?: ProbePingSeries[]
}

export function toProbeServer(node: MonitorNode, ctx: ServerContext, now = Date.now()): ProbeServer {
  const m = node.metrics
  const cc = (node.country || '').trim().toUpperCase() || undefined
  const key = (node.name || '').trim().toLowerCase()
  const location = ctx.locations.get(key)
  const override = location ? parseLocation(location) : undefined
  const monthUp = num(node.month_tx) ?? num(m?.month_tx)
  const monthDown = num(node.month_rx) ?? num(m?.month_rx)
  const monthUsed = num(node.month_used) ?? ((monthUp ?? 0) + (monthDown ?? 0))
  const dayUp = num(node.day_tx)
  const dayDown = num(node.day_rx)
  const cycle = renewalCycle(node.billing_cycle)
  // "Offline since" on the hub's clock: last_seen_ago is counted there, while
  // last_seen against this browser's clock is off by however far that clock is.
  const ago = num(node.last_seen_ago)
  const lastSeen = num(node.last_seen)
  const lastSeenMs = ago !== undefined ? now - ago * 1000 : lastSeen ? lastSeen * 1000 : undefined
  const cpu = num(m?.cpu)

  const server: ProbeServer = {
    name: node.name || `节点 ${node.id}`,
    region: cc ? countryFlag(cc) : undefined,
    region_country: cc,
    region_city: override?.city,
    online: !!node.online,
    last_seen: !node.online && lastSeenMs !== undefined ? new Date(lastSeenMs).toISOString() : undefined,
    upload_speed: node.online ? num(m?.net_tx) ?? 0 : 0,
    download_speed: node.online ? num(m?.net_rx) ?? 0 : 0,
    traffic_used: monthUsed,
    traffic_used_up: monthUp,
    traffic_used_down: monthDown,
    traffic_limit: num(node.traffic_limit) || undefined,
    traffic_stats_mode: trafficStatsMode(node.traffic_mode),
    traffic_base: node.traffic_base === 1000 ? 1000 : 1024,
    period_start: node.month_start || undefined,
    cumulative_up: num(node.total_tx) ?? num(m?.total_tx),
    cumulative_down: num(node.total_rx) ?? num(m?.total_rx),
    // A report may omit any figure; the hub passes on only what the agent sent.
    cpu_pct: cpu !== undefined ? Math.round(cpu * 10) / 10 : undefined,
    loadavg: m?.load?.length === 3 ? m.load.map((v) => Number(v).toFixed(2)).join(' ') : undefined,
    mem_used: num(m?.mem_used),
    mem_total: num(m?.mem_total) || num(node.mem_total),
    disk_used: num(m?.disk_used),
    disk_total: num(m?.disk_total) || num(node.disk_total),
    uptime: num(m?.uptime),
    cpu_model: node.cpu_name || undefined,
    cpu_cores: num(node.cpu_cores) || undefined,
    os: node.os || undefined,
    kernel: node.kernel || undefined,
    arch: node.arch || undefined,
    virt: node.virt || undefined,
    swap_used: num(m?.swap_used),
    swap_total: num(m?.swap_total) ?? num(node.swap_total),
    procs: num(m?.procs),
    group: node.group?.trim() || undefined,
    tcp_connections: num(m?.tcp),
    udp_connections: num(m?.udp),
    expires_at: node.expires_at || undefined,
    // Days left on the provider's calendar, as the hub counts them; the UI's
    // expiry figures read this rather than the date against the visitor's clock.
    expires_in_days: typeof node.expires_in === 'number' && Number.isFinite(node.expires_in) ? node.expires_in : undefined,
    renewal_price: typeof node.price === 'number' && node.price > 0 ? node.price : undefined,
    renewal_cycle: cycle,
    renewal_currency: normalizeCurrency(node.currency),
    provider_name: ctx.lines.get(key),
    ping: ctx.ping,
  }
  if (override?.coords) server.geo_override = { coords: override.coords, city: override.city }
  if (dayUp !== undefined || dayDown !== undefined) {
    server.daily_traffic = [{
      date: nodeToday(node),
      uplink: dayUp ?? 0,
      downlink: dayDown ?? 0,
      total: (dayUp ?? 0) + (dayDown ?? 0),
    }]
  }
  return server
}

export function toProbePayload(
  nodes: MonitorNode[],
  me: MonitorMe | undefined,
  settings: ThemeSettings,
  pingByNode: Map<number, ProbePingSeries[]>,
): ProbePayload {
  const ctx = { locations: parseLines(settings.node_locations), lines: parseLines(settings.node_lines) }
  return {
    enabled: true,
    block_login: false,
    show_name: true,
    show_globe: true,
    show_forward: false,
    history_days: num(me?.history_days) || 7,
    title: settings.site_title.trim() || me?.site_name?.trim() || 'Monitor',
    appearance: { theme: 'backbone', color_mode: settings.color_mode },
    // An offline node has no current latency; its last round's figures would read as live.
    servers: orderNodes(nodes).map((node) => toProbeServer(node, { ...ctx, ping: node.online ? pingByNode.get(node.id) : undefined })),
  }
}

// ===== History =====

export type RangeSpec = { hours: number; bucketSec: number }

/** Same buckets as the original theme's ranges: 1h…7d, plus 14d / 30d now that monitor keeps longer history. */
export function rangeSpec(range: string): RangeSpec {
  const fixed: Record<string, RangeSpec> = {
    '1h': { hours: 1, bucketSec: 300 },
    '6h': { hours: 6, bucketSec: 600 },
    '24h': { hours: 24, bucketSec: 1800 },
  }
  if (fixed[range]) return fixed[range]
  const days = /^(\d+)d$/.exec(range)
  if (!days) return fixed['24h']
  const d = Math.max(1, Number(days[1]))
  return { hours: d * 24, bucketSec: d <= 3 ? 3600 : d <= 7 ? 7200 : d <= 14 ? 14400 : 21600 }
}

/**
 * Points to ask the hub for. It accepts 60–1440 and turns them into a step of
 * whole minutes (whole hours past 7 days), rounding the step up. Asking for a
 * whole multiple of the UI's bucket count makes that step divide the bucket
 * evenly, so each UI bucket gathers the same number of hub rows instead of one
 * or two by turns.
 */
export function pointsFor(spec: RangeSpec): number {
  const buckets = Math.max(1, Math.round((spec.hours * 3600) / spec.bucketSec))
  return Math.min(1440, buckets * Math.ceil(60 / buckets))
}

type Acc = { ms: number; ok: number; loss: number; samples: number }

/**
 * Re-bucket monitor's ping rows onto the UI's grid: `count` buckets of
 * `bucketSec` ending at the current bucket, as the original backend served them.
 * Empty buckets are { ms: 0, loss: 0 }, which the charts read as "no data".
 */
export function buildPingSeries(
  history: MonitorHistory,
  spec: RangeSpec,
  ispOverrides: Map<string, string>,
  nowSec = Math.floor(Date.now() / 1000),
): ProbePingSeries[] {
  const count = Math.max(6, Math.round((spec.hours * 3600) / spec.bucketSec))
  const endTs = nowSec - (nowSec % spec.bucketSec)
  const startTs = endTs - (count - 1) * spec.bucketSec
  const byTask = new Map<number, { acc: Acc[]; lastMs: number; lastTs: number; lossSum: number; n: number }>()

  for (const point of history.ping || []) {
    if (!Number.isFinite(point.ts)) continue
    let entry = byTask.get(point.task_id)
    if (!entry) {
      entry = { acc: Array.from({ length: count }, () => ({ ms: 0, ok: 0, loss: 0, samples: 0 })), lastMs: 0, lastTs: 0, lossSum: 0, n: 0 }
      byTask.set(point.task_id, entry)
    }
    const loss = typeof point.loss === 'number' ? point.loss : point.latency === null ? 100 : 0
    entry.lossSum += loss
    entry.n++
    if (point.ts < startTs - spec.bucketSec || point.ts > endTs + spec.bucketSec) continue
    const idx = Math.min(count - 1, Math.max(0, Math.floor((point.ts - startTs) / spec.bucketSec)))
    const bucket = entry.acc[idx]
    bucket.samples++
    bucket.loss += loss
    if (typeof point.latency === 'number' && point.latency > 0) {
      bucket.ms += point.latency
      bucket.ok++
      if (point.ts >= entry.lastTs) {
        entry.lastTs = point.ts
        entry.lastMs = point.latency
      }
    }
  }

  // Keep the hub's probe order (it sends ping rows grouped in panel order).
  const order = [...byTask.keys()]
  for (const id of Object.keys(history.probes || {}).map(Number)) if (!order.includes(id)) order.push(id)

  return order.filter((id) => byTask.has(id)).map((id) => {
    const entry = byTask.get(id)!
    const label = history.probes?.[String(id)] || `探测 ${id}`
    const override = ispOverrides.get(label.trim().toLowerCase())
    const buckets: ProbeBucket[] = entry.acc.map((b) => b.samples === 0
      ? { ms: 0, loss: 0 }
      : { ms: b.ok ? Math.round((b.ms / b.ok) * 10) / 10 : 0, loss: Math.round((b.loss / b.samples) * 10) / 10 })
    const windowLoss = history.loss?.[String(id)]
    return {
      key: `monitor-task-${id}`,
      label,
      isp: (override && normalizeIsp(override)) || inferPingIsp(label),
      current_ms: Math.round(entry.lastMs * 10) / 10,
      loss_pct: Math.round((typeof windowLoss === 'number' ? windowLoss : entry.n ? entry.lossSum / entry.n : 0) * 10) / 10,
      buckets,
    }
  })
}

export type MetricPoint = { t: number; value: number | null }
export type SystemSeries = Record<string, MetricPoint[]>

export function buildSystemSeries(history: MonitorHistory, node?: MonitorNode): SystemSeries {
  const series: SystemSeries = {
    cpu_pct: [], mem_used: [], mem_total: [], disk_used: [], disk_total: [],
    upload_speed: [], download_speed: [], tcp_connections: [], udp_connections: [],
  }
  const memTotal = num(node?.metrics?.mem_total) || num(node?.mem_total)
  const diskTotal = num(node?.metrics?.disk_total) || num(node?.disk_total)
  for (const p of history.metrics || []) {
    const t = p.ts
    if (!Number.isFinite(t)) continue
    const push = (key: string, value: unknown) => { if (typeof value === 'number' && Number.isFinite(value)) series[key].push({ t, value }) }
    push('cpu_pct', p.cpu)
    push('mem_used', p.mem_used)
    if (memTotal) push('mem_total', memTotal)
    push('disk_used', p.disk_used)
    if (diskTotal) push('disk_total', diskTotal)
    push('upload_speed', p.net_tx)
    push('download_speed', p.net_rx)
    push('tcp_connections', p.tcp)
    push('udp_connections', p.udp)
  }
  return series
}

// ===== Daily traffic =====

export type DailyRow = { date: string; uplink: number; downlink: number; total: number }

/**
 * Daily traffic rebuilt from history. monitor publishes only today's counters,
 * but each history point carries the mean rx/tx rate over the minutes it holds,
 * so rate × those minutes is that point's traffic. Points are summed into the
 * browser's calendar days, oldest first. An estimate: a mean of reports, not
 * the interface counters.
 */
export function dailyFromHistory(history: MonitorHistory): DailyRow[] {
  const step = history.step && history.step > 0 ? history.step : 3600
  const byDate = new Map<string, DailyRow>()
  for (const p of history.metrics || []) {
    if (!Number.isFinite(p.ts)) continue
    const seconds = (typeof p.minutes === 'number' && p.minutes >= 0 ? p.minutes * 60 : step)
    const down = (num(p.net_rx) ?? 0) * seconds
    const up = (num(p.net_tx) ?? 0) * seconds
    const date = localDate(new Date(p.ts * 1000))
    const row = byDate.get(date) ?? { date, uplink: 0, downlink: 0, total: 0 }
    row.uplink += up
    row.downlink += down
    row.total += up + down
    byDate.set(date, row)
  }
  return [...byDate.values()]
    .sort((a, b) => a.date.localeCompare(b.date))
    .map((r) => ({ date: r.date, uplink: Math.round(r.uplink), downlink: Math.round(r.downlink), total: Math.round(r.total) }))
}

/** Several nodes' days added together, by date. */
export function sumDaily(lists: DailyRow[][]): DailyRow[] {
  const byDate = new Map<string, DailyRow>()
  for (const rows of lists) {
    for (const r of rows) {
      const acc = byDate.get(r.date) ?? { date: r.date, uplink: 0, downlink: 0, total: 0 }
      acc.uplink += r.uplink
      acc.downlink += r.downlink
      acc.total += r.total
      byDate.set(r.date, acc)
    }
  }
  return [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date))
}

/**
 * Today so far plus the `days - 1` whole days before it, from local midnight,
 * so no day at the start of the window is cut short. One point per hour: the
 * hub's step is then an hour on both its minute and hour tiers, and its window
 * opens on an hour boundary.
 */
export function dailyQuery(days: number, now = new Date()): string {
  const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  // Whole hours since midnight, rounded down: the hub opens the window at
  // now − hours aligned down to the hour, which is then midnight itself.
  // Rounded up, it would reach into the hour before midnight.
  const today = Math.floor((now.getTime() - midnight) / 3_600_000)
  const hours = Math.max(1, (Math.max(1, Math.round(days)) - 1) * 24 + today)
  return `hours=${hours}&points=${Math.min(1440, hours)}&series=metrics`
}

// ===== Visitor =====

/** Parse Cloudflare's /cdn-cgi/trace ("key=value" lines) into the visitor shape the UI reads. */
export function parseCfTrace(text: string): Record<string, unknown> | null {
  const fields = new Map<string, string>()
  for (const line of text.split(/\r?\n/)) {
    const at = line.indexOf('=')
    if (at > 0) fields.set(line.slice(0, at).trim(), line.slice(at + 1).trim())
  }
  const ip = fields.get('ip')
  const colo = fields.get('colo')
  if (!ip || !colo) return null
  const http = fields.get('http')
  return {
    ip,
    country: fields.get('loc') || undefined,
    colo,
    http_protocol: http ? http.toUpperCase() : undefined,
    tls_version: fields.get('tls') || undefined,
    detected_at: new Date().toISOString(),
    source: 'cdn-cgi-trace',
  }
}
