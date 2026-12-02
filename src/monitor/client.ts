// The original theme ran behind a Cloudflare Worker that converted each probe
// backend into /api/probe, /api/series, /api/visitor and a stream. A monitor
// theme is static files with no server of its own, so this module plays that
// Worker's part in the browser: it reads monitor's public API and answers the
// UI's requests locally. Nothing here leaves the hub's origin.
import type { ProbePayload, ProbePingSeries } from '../types'
import {
  buildPingSeries, buildSystemSeries, dailyFromHistory, dailyQuery, mergeSettings, orderNodes, parseCfTrace, parseLines,
  pointsFor, rangeSpec, sumDaily, toProbePayload, DEFAULT_SETTINGS, type DailyRow,
} from './adapter'
import type { MonitorHistory, MonitorMe, MonitorNode, ThemeSettings } from './types'
import { lookupCarrier } from './carrier-lookup'
import { lookupGlobal } from './asn-lookup'
import { cnCarrierName } from './cn-carriers'
import manifest from '../../theme.json'

const realFetch: typeof fetch = window.fetch.bind(window)
const THEME_SHORT = manifest.short
// The last hour in 30 blocks of 2 minutes: the latency strips on cards and the
// node card draw one block per bucket.
const LIVE_PING_SPEC = { hours: 1, bucketSec: 120 }

class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

/** The hub answers errors as one line of plain Chinese text; anything else came from a proxy in front of it. */
async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await realFetch(path, { cache: 'no-store', signal, credentials: 'same-origin' })
  if (!res.ok) {
    const text = res.headers.get('content-type')?.startsWith('text/plain') ? (await res.text()).trim() : ''
    throw new HttpError(res.status, text || `HTTP ${res.status}`)
  }
  try {
    return (await res.json()) as T
  } catch {
    throw new HttpError(res.status, '收到的不是状态数据')
  }
}

// ===== Shared state =====

let nodes: MonitorNode[] | undefined
let me: MonitorMe | undefined
let settings: ThemeSettings = DEFAULT_SETTINGS
const pingByNode = new Map<number, ProbePingSeries[]>()
const listeners = new Set<(payload: ProbePayload) => void>()

function currentPayload(): ProbePayload {
  return toProbePayload(nodes || [], me, settings, pingByNode)
}

function publish() {
  if (!nodes) return
  const payload = currentPayload()
  for (const fn of listeners) fn(payload)
}

function setNodes(list: MonitorNode[]) {
  nodes = Array.isArray(list) ? list : []
  startPingLoop()
  publish()
}

let mePromise: Promise<MonitorMe | undefined> | undefined
function loadMe(): Promise<MonitorMe | undefined> {
  mePromise ??= getJson<MonitorMe>('/api/me')
    .then((value) => (me = value))
    .catch(() => {
      mePromise = undefined
      return me
    })
  return mePromise
}

let settingsPromise: Promise<ThemeSettings> | undefined
/** Never rejects: a hub predating theme settings, or any failure, gives the defaults. */
export function loadSettings(): Promise<ThemeSettings> {
  settingsPromise ??= getJson<unknown>(`/api/themes/${THEME_SHORT}/config`)
    .then((saved) => (settings = mergeSettings(saved)))
    .catch(() => (settings = mergeSettings({})))
  return settingsPromise
}

async function refreshNodes(): Promise<MonitorNode[]> {
  const body = await getJson<{ nodes?: MonitorNode[] }>('/api/nodes')
  setNodes(body.nodes || [])
  return nodes!
}

// ===== History requests =====
// The hub builds at most four history windows at once for all callers together
// (HISTORY_GATE in api.rs) and refuses the rest with 503 instead of queueing
// them. So this page keeps a single history request in flight; a chart the
// visitor opened goes ahead of the background latency refresh, and a refusal is
// retried after a pause rather than shown as a failed chart.

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))
const aborted = () => new DOMException('Aborted', 'AbortError')

type HistoryJob = {
  path: string
  urgent: boolean
  signal?: AbortSignal
  resolve: (history: MonitorHistory) => void
  reject: (cause: unknown) => void
}
const historyJobs: HistoryJob[] = []
let historyBusy = false

function fetchHistory(path: string, urgent: boolean, signal?: AbortSignal): Promise<MonitorHistory> {
  return new Promise((resolve, reject) => {
    const job = { path, urgent, signal, resolve, reject }
    if (urgent) {
      // After any other chart already waiting, ahead of every background request.
      const at = historyJobs.findIndex((queued) => !queued.urgent)
      historyJobs.splice(at < 0 ? historyJobs.length : at, 0, job)
    } else {
      historyJobs.push(job)
    }
    void pumpHistory()
  })
}

async function pumpHistory() {
  if (historyBusy) return
  const job = historyJobs.shift()
  if (!job) return
  historyBusy = true
  try {
    for (let attempt = 0; ; attempt++) {
      if (job.signal?.aborted) throw aborted()
      // History requests go one at a time, so one that never answers would stall
      // every later one (the side panel's 电信 / 联通 / 移动 latency included):
      // give each attempt 15 s.
      const timeout = new AbortController()
      const timer = window.setTimeout(() => timeout.abort(), 15_000)
      const onAbort = () => timeout.abort()
      job.signal?.addEventListener('abort', onAbort)
      try {
        job.resolve(await getJson<MonitorHistory>(job.path, timeout.signal))
        break
      } catch (cause) {
        if (job.signal?.aborted) throw cause
        const refused = cause instanceof HttpError && cause.status === 503
        const timedOut = timeout.signal.aborted
        if ((!refused && !timedOut) || attempt >= (job.urgent ? 4 : 2)) throw cause
        await sleep(800 * 2 ** attempt + Math.random() * 600)
      } finally {
        window.clearTimeout(timer)
        job.signal?.removeEventListener('abort', onAbort)
      }
    }
  } catch (cause) {
    job.reject(cause)
  } finally {
    historyBusy = false
    void pumpHistory()
  }
}

// ===== Latency for the radar and cards =====
// /api/nodes carries no latency, so each node's last hour of ping records is
// fetched on a slower timer and merged into every payload. Requests go one at
// a time, spread over the interval, and each tab starts its rounds at its own
// offset, so many open pages do not reach the hub's history gate together.

let pingTimer: number | undefined
let pingRunning = false
let firstPingRound = true

function startPingLoop() {
  if (pingTimer !== undefined || pingRunning) return
  void runPingRound()
}

async function runPingRound() {
  pingRunning = true
  pingTimer = undefined
  const interval = settings.ping_refresh_seconds * 1000
  try {
    if (!document.hidden && nodes?.length) {
      const isp = parseLines(settings.ping_isp)
      for (const node of nodes) if (!node.online) pingByNode.delete(node.id)
      const queue = orderNodes(nodes).filter((node) => node.online)
      // The first round fills the radar as fast as the queue allows; later ones
      // use about half the interval, at most 3 s between two requests.
      const gap = firstPingRound ? 0 : Math.min(3000, (interval * 0.5) / Math.max(1, queue.length))
      for (const [i, node] of queue.entries()) {
        if (i > 0 && gap > 0) await sleep(gap)
        if (document.hidden) break
        try {
          const history = await fetchHistory(
            `/api/nodes/${node.id}/metrics?hours=${LIVE_PING_SPEC.hours}&points=60&series=ping`,
            false,
          )
          pingByNode.set(node.id, buildPingSeries(history, LIVE_PING_SPEC, isp))
          // The first round shows each node as soon as its figures land
          if (firstPingRound) publish()
        } catch {
          // Keep the previous round's figures for this node.
        }
      }
      firstPingRound = false
      publish()
    }
  } finally {
    pingRunning = false
    pingTimer = window.setTimeout(() => void runPingRound(), interval * (0.85 + Math.random() * 0.3))
  }
}

// ===== Live stream =====

const GZIP = typeof DecompressionStream === 'function' ? '?gzip' : ''
const frameText = (data: string | Blob): Promise<string> =>
  typeof data === 'string'
    ? Promise.resolve(data)
    : new Response(data.stream().pipeThrough(new DecompressionStream('gzip'))).text()

/**
 * Stands in for the WebSocket the original stream used: it holds a socket to
 * monitor's /api/ws and hands use-probe a full ProbePayload object per push
 * (and again whenever a latency round lands).
 */
export class MonitorLiveSocket {
  static readonly CONNECTING = 0
  static readonly OPEN = 1
  static readonly CLOSING = 2
  static readonly CLOSED = 3

  readyState = MonitorLiveSocket.CONNECTING
  onmessage: ((event: { data: ProbePayload }) => void) | null = null
  onerror: (() => void) | null = null
  onclose: (() => void) | null = null

  private readonly socket: WebSocket
  private readonly unsubscribe: () => void

  constructor() {
    const listener = (payload: ProbePayload) => {
      if (this.readyState === MonitorLiveSocket.OPEN) this.onmessage?.({ data: payload })
    }
    listeners.add(listener)
    this.unsubscribe = () => listeners.delete(listener)

    const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
    this.socket = new WebSocket(`${protocol}//${location.host}/api/ws${GZIP}`)
    this.socket.onopen = () => {
      this.readyState = MonitorLiveSocket.OPEN
      void loadMe()
    }
    // Frames decode asynchronously (gzip); keep them in arrival order.
    let decoded = Promise.resolve()
    this.socket.onmessage = (event) => {
      decoded = decoded
        .then(async () => {
          const frame = JSON.parse(await frameText(event.data)) as { nodes?: MonitorNode[] }
          if (this.readyState !== MonitorLiveSocket.OPEN || !Array.isArray(frame.nodes)) return
          setNodes(frame.nodes)
        })
        .catch((cause) => console.warn('monitor: live frame dropped', cause))
    }
    this.socket.onerror = () => this.onerror?.()
    this.socket.onclose = () => {
      this.readyState = MonitorLiveSocket.CLOSED
      this.unsubscribe()
      this.onclose?.()
    }
  }

  close() {
    if (this.readyState === MonitorLiveSocket.CLOSED) return
    this.readyState = MonitorLiveSocket.CLOSING
    this.unsubscribe()
    this.socket.close()
  }
}

// ===== Local answers to the original Worker's endpoints =====

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json; charset=utf-8' } })
const text = (body: string, status: number) =>
  new Response(body, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } })
const failed = (cause: unknown) =>
  cause instanceof HttpError
    ? text(cause.status === 401 ? '站长没有开放公开状态页' : cause.message, cause.status || 502)
    : text('网络连接失败，稍后再试', 503)

async function probeHandler(): Promise<Response> {
  try {
    await Promise.all([loadSettings(), loadMe(), refreshNodes()])
    return json(currentPayload())
  } catch (cause) {
    return failed(cause)
  }
}

async function seriesHandler(url: URL, signal?: AbortSignal): Promise<Response> {
  const index = Math.max(0, Number.parseInt(url.searchParams.get('server') || '0', 10) || 0)
  const range = url.searchParams.get('range') || '24h'
  const system = url.searchParams.get('metric') === 'system'
  const spec = rangeSpec(range)
  const nowSec = Math.floor(Date.now() / 1000)
  try {
    await loadSettings()
    const list = nodes ?? (await refreshNodes())
    const node = orderNodes(list)[index]
    if (!node) return json({ success: false, generated_at: nowSec, bucket_sec: spec.bucketSec, all_series: [], series: {} })
    const history = await fetchHistory(
      `/api/nodes/${node.id}/metrics?hours=${spec.hours}&points=${pointsFor(spec)}&series=${system ? 'metrics' : 'ping'}`,
      true,
      signal,
    )
    if (system) {
      return json({ success: true, generated_at: nowSec, bucket_sec: history.step || spec.bucketSec, series: buildSystemSeries(history, node) })
    }
    return json({
      success: true,
      generated_at: nowSec,
      bucket_sec: spec.bucketSec,
      all_series: buildPingSeries(history, spec, parseLines(settings.ping_isp), nowSec),
    })
  } catch (cause) {
    // A chart that moved on (another range, another node) rejects as fetch would.
    if (cause instanceof DOMException && cause.name === 'AbortError') throw cause
    return failed(cause)
  }
}

// Daily traffic rebuilt from history (see adapter `dailyFromHistory`), per node
// or summed over the fleet. Built when a chart asks and kept for ten minutes:
// the fleet sum is one history request per node, queued like the rest.
const DAILY_TTL_MS = 10 * 60 * 1000
const dailyCache = new Map<string, { at: number; rows: DailyRow[] }>()

async function nodeDaily(node: MonitorNode, days: number, signal?: AbortSignal): Promise<DailyRow[]> {
  const key = `${node.id}:${days}`
  const hit = dailyCache.get(key)
  if (hit && Date.now() - hit.at < DAILY_TTL_MS) return hit.rows
  const rows = dailyFromHistory(await fetchHistory(`/api/nodes/${node.id}/metrics?${dailyQuery(days)}`, true, signal))
  dailyCache.set(key, { at: Date.now(), rows })
  return rows
}

async function dailyHandler(url: URL, signal?: AbortSignal): Promise<Response> {
  const days = Math.min(30, Math.max(1, Number.parseInt(url.searchParams.get('days') || '30', 10) || 30))
  const server = url.searchParams.get('server')
  try {
    const list = orderNodes(nodes ?? (await refreshNodes()))
    if (server === null || server === 'all') {
      const lists: DailyRow[][] = []
      for (const node of list) {
        try {
          lists.push(await nodeDaily(node, days, signal))
        } catch (cause) {
          if (cause instanceof DOMException && cause.name === 'AbortError') throw cause
          // One node's history failing leaves the rest of the fleet's sum standing.
        }
      }
      return json({ success: true, estimated: true, rows: sumDaily(lists) })
    }
    const node = list[Math.max(0, Number.parseInt(server, 10) || 0)]
    if (!node) return json({ success: false, rows: [] })
    return json({ success: true, estimated: true, rows: await nodeDaily(node, days, signal) })
  } catch (cause) {
    if (cause instanceof DOMException && cause.name === 'AbortError') throw cause
    return failed(cause)
  }
}

/**
 * The visitor's own address and Cloudflare PoP, from the same-origin
 * /cdn-cgi/trace Cloudflare serves on every proxied site. Without Cloudflare in
 * front of the hub that path falls through to this theme's index.html, which
 * parseCfTrace rejects, and the panel reports it cannot locate the visitor.
 */
async function visitorHandler(): Promise<Response> {
  await loadSettings()
  if (!settings.visitor_trace) return text('站长关闭了访客线路', 404)
  try {
    const started = performance.now()
    const res = await realFetch('/cdn-cgi/trace', { cache: 'no-store', signal: AbortSignal.timeout(5000) })
    const body = res.ok ? await res.text() : ''
    // The page shows this as the HTTP round trip to the site's Cloudflare edge.
    // Timed here, around the trace alone: the UI otherwise times the whole
    // lookup, which the first time includes downloading the carrier table.
    const httpRtt = Math.max(1, Math.round(performance.now() - started))
    const visitor = parseCfTrace(body)
    if (!visitor) return text('站点未经 Cloudflare 代理，无法识别访客线路', 503)
    // The trace has no ASN. Name the carrier in this browser, from the global
    // sharded table (a few KiB: the slice holding this address and one slice of
    // names), in Chinese for China's carriers. The bundled table of Chinese
    // carriers answers only when the global one is missing or has no entry.
    const ip = typeof visitor.ip === 'string' ? visitor.ip : ''
    const found = ip ? (await lookupGlobal(ip)) ?? (await lookupCarrier(ip)) : null
    const carrier = found ? { asn: found.asn, isp: cnCarrierName(found.asn) ?? found.isp } : null
    return json({ ...visitor, http_rtt_ms: httpRtt, ...(carrier ? { asn: carrier.asn, isp: carrier.isp } : {}) })
  } catch {
    return text('无法获取访客信息', 503)
  }
}

async function themeConfigHandler(): Promise<Response> {
  const s = await loadSettings()
  return json({ networkSpeedUnit: s.network_speed_unit, showConnectionChart: false })
}

const handlers: Record<string, (url: URL, signal?: AbortSignal) => Promise<Response>> = {
  '/api/probe': probeHandler,
  '/api/series': seriesHandler,
  '/api/daily': dailyHandler,
  '/api/visitor': visitorHandler,
  '/api/theme-config': themeConfigHandler,
  '/api/forward': async () => json({ chains: [] }),
  '/api/member-activity': async () => text('Not found', 404),
}

/** Route the UI's requests for the original Worker's endpoints to the handlers above. */
export function installMonitorShim() {
  window.fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
    const url = new URL(raw, location.href)
    const handler = url.origin === location.origin ? handlers[url.pathname] : undefined
    if (handler) {
      if (init?.signal?.aborted) return Promise.reject(aborted())
      return handler(url, init?.signal ?? undefined)
    }
    return realFetch(input, init)
  }
}
