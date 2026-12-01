// The original theme ran behind a Cloudflare Worker that converted each probe
// backend into /api/probe, /api/series, /api/visitor and a stream. A monitor
// theme is static files with no server of its own, so this module plays that
// Worker's part in the browser: it reads monitor's public API and answers the
// UI's requests locally. Nothing here leaves the hub's origin.
import type { ProbePayload, ProbePingSeries } from '../types'
import {
  buildPingSeries, buildSystemSeries, mergeSettings, orderNodes, parseCfTrace, parseLines,
  pointsFor, rangeSpec, toProbePayload, DEFAULT_SETTINGS,
} from './adapter'
import type { MonitorHistory, MonitorMe, MonitorNode, ThemeSettings } from './types'
import manifest from '../../theme.json'

const realFetch: typeof fetch = window.fetch.bind(window)
const THEME_SHORT = manifest.short
const LIVE_PING_SPEC = { hours: 1, bucketSec: 300 }
const PING_CONCURRENCY = 4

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

// ===== Latency for the radar and cards =====
// /api/nodes carries no latency, so each node's last hour of ping records is
// fetched on a slower timer and merged into every payload.

let pingTimer: number | undefined
let pingRunning = false

function startPingLoop() {
  if (pingTimer !== undefined || pingRunning) return
  void runPingRound()
}

async function runPingRound() {
  pingRunning = true
  pingTimer = undefined
  try {
    if (!document.hidden && nodes?.length) {
      const isp = parseLines(settings.ping_isp)
      for (const node of nodes) if (!node.online) pingByNode.delete(node.id)
      const queue = orderNodes(nodes).filter((node) => node.online)
      const worker = async () => {
        for (let node = queue.shift(); node; node = queue.shift()) {
          try {
            const history = await getJson<MonitorHistory>(
              `/api/nodes/${node.id}/metrics?hours=${LIVE_PING_SPEC.hours}&points=60&series=ping`,
            )
            pingByNode.set(node.id, buildPingSeries(history, LIVE_PING_SPEC, isp))
          } catch {
            // Keep the previous round's figures for this node.
          }
        }
      }
      await Promise.all(Array.from({ length: PING_CONCURRENCY }, worker))
      publish()
    }
  } finally {
    pingRunning = false
    pingTimer = window.setTimeout(() => void runPingRound(), settings.ping_refresh_seconds * 1000)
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

async function seriesHandler(url: URL): Promise<Response> {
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
    const history = await getJson<MonitorHistory>(
      `/api/nodes/${node.id}/metrics?hours=${spec.hours}&points=${pointsFor(spec)}&series=${system ? 'metrics' : 'ping'}`,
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
    const res = await realFetch('/cdn-cgi/trace', { cache: 'no-store', signal: AbortSignal.timeout(5000) })
    const visitor = res.ok ? parseCfTrace(await res.text()) : null
    return visitor ? json(visitor) : text('站点未经 Cloudflare 代理，无法识别访客线路', 503)
  } catch {
    return text('无法获取访客信息', 503)
  }
}

async function themeConfigHandler(): Promise<Response> {
  const s = await loadSettings()
  return json({ networkSpeedUnit: s.network_speed_unit, showConnectionChart: false })
}

const handlers: Record<string, (url: URL) => Promise<Response>> = {
  '/api/probe': probeHandler,
  '/api/series': seriesHandler,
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
      if (init?.signal?.aborted) return Promise.reject(new DOMException('Aborted', 'AbortError'))
      return handler(url)
    }
    return realFetch(input, init)
  }
}
