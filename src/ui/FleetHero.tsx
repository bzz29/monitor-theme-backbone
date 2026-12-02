// The top of the cluster overview, set like a poster:
//   1. a Klein-blue band: live throughput in very large figures over its curve,
//      the online count, and the whole fleet as a list of fibre strands
//      (one StrandMark per node; click a row to open that node),
//   2. a ruled strip: traffic this cycle, monthly cost, renewals due, and the
//      latency classes.
import { useEffect, useId, useRef, useState, type PointerEvent, type RefObject } from 'react'
import { LATENCY_TIERS, UNKNOWN_CSS, latencyTier } from '../monitor/latency-palette'
import type { ProbePingSeries } from '../types'
import { StrandMark } from './StrandMark'

type Sample = { t: number; down: number; up: number }

// Kept at module level so switching views and coming back keeps the curve.
const samples: Sample[] = []
const KEEP = 150 // ~5 minutes of 2-second pushes

function useThroughputHistory(down: number, up: number): Sample[] {
  const [, bump] = useState(0)
  useEffect(() => {
    const now = Date.now()
    const last = samples[samples.length - 1]
    if (last && now - last.t < 1200) return
    samples.push({ t: now, down, up })
    while (samples.length > KEEP) samples.shift()
    bump((n) => n + 1)
  }, [down, up])
  return samples
}

const reducedMotion = () => typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches

/** Eases a figure to its new value over ~450 ms instead of jumping. */
function useTween(value: number): number {
  const [shown, setShown] = useState(value)
  const from = useRef(value)
  useEffect(() => {
    if (reducedMotion() || !Number.isFinite(value)) {
      from.current = value
      setShown(value)
      return
    }
    const start = performance.now()
    const a = from.current
    let raf = 0
    const step = (now: number) => {
      const k = Math.min(1, (now - start) / 450)
      const e = 1 - Math.pow(1 - k, 3)
      const v = a + (value - a) * e
      from.current = v
      setShown(v)
      if (k < 1) raf = requestAnimationFrame(step)
    }
    raf = requestAnimationFrame(step)
    return () => cancelAnimationFrame(raf)
  }, [value])
  return shown
}

function splitUnit(text: string): [string, string] {
  const i = text.lastIndexOf(' ')
  return i > 0 ? [text.slice(0, i), text.slice(i + 1)] : [text, '']
}

function clock(t: number): string {
  const d = new Date(t)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
}

const VW = 600
// At most 4 minutes across; older samples (kept up to 5 minutes) slide off the left edge
const SPAN_MAX = 240_000
const VH = 120

/** Monotone cubic through the points (no overshoot); returns the path and the slope at each point. */
function monotone(xs: number[], ys: number[]): { d: string; tan: number[] } {
  const n = xs.length
  const m: number[] = []
  for (let i = 0; i < n - 1; i++) m.push((ys[i + 1] - ys[i]) / Math.max(1e-6, xs[i + 1] - xs[i]))
  const tan = xs.map((_, i) => {
    if (i === 0) return m[0] ?? 0
    if (i === n - 1) return m[n - 2] ?? 0
    const a = m[i - 1]
    const b = m[i]
    if (a * b <= 0) return 0
    const h0 = xs[i] - xs[i - 1]
    const h1 = xs[i + 1] - xs[i]
    return (3 * (h0 + h1)) / ((2 * h1 + h0) / a + (h1 + 2 * h0) / b)
  })
  let d = `M${xs[0].toFixed(1)} ${ys[0].toFixed(1)}`
  for (let i = 0; i < n - 1; i++) {
    const dx = (xs[i + 1] - xs[i]) / 3
    d += `C${(xs[i] + dx).toFixed(1)} ${(ys[i] + tan[i] * dx).toFixed(1)} ${(xs[i + 1] - dx).toFixed(1)} ${(ys[i + 1] - tan[i + 1] * dx).toFixed(1)} ${xs[i + 1].toFixed(1)} ${ys[i + 1].toFixed(1)}`
  }
  return { d, tan }
}

/** The curve's height at x (same cubic as the drawn path). */
function curveAt(x: number, xs: number[], ys: number[], tan: number[]): number {
  let j = 0
  while (j < xs.length - 2 && xs[j + 1] < x) j++
  const dx = xs[j + 1] - xs[j]
  if (!(dx > 0)) return ys[j]
  const h = Math.min(1, Math.max(0, (x - xs[j]) / dx))
  const h2 = h * h
  const h3 = h2 * h
  return (2 * h3 - 3 * h2 + 1) * ys[j] + (h3 - 2 * h2 + h) * dx * tan[j] + (-2 * h3 + 3 * h2) * ys[j + 1] + (h3 - h2) * dx * tan[j + 1]
}

/**
 * Live throughput. The curve scrolls continuously: it is drawn one push interval
 * behind real time, so each new sample slides in from the right edge instead of
 * the whole line jumping; the vertical scale eases to new peaks. Drawn straight
 * into the SVG on every animation frame, outside React.
 */
function ThroughputChart({ history, formatSpeed, en }: { history: Sample[]; formatSpeed: (b: number) => string; en: boolean }) {
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const [hoverF, setHoverF] = useState<number | null>(null)
  const hoverRef = useRef<number | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const areaRef = useRef<SVGPathElement>(null)
  const downRef = useRef<SVGPathElement>(null)
  const upRef = useRef<SVGPathElement>(null)
  const headDown = useRef<HTMLElement>(null)
  const headUp = useRef<HTMLElement>(null)
  const clipId = `mt-clip${useId().replace(/[^a-zA-Z0-9]/g, '')}`
  const ready = history.length >= 2

  useEffect(() => {
    if (!ready) return
    const still = reducedMotion()
    let raf = 0
    let last = performance.now()
    let shownNow = 0
    let top = 0
    let lastIdx: number | null = null
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame)
      const dt = Math.min(250, now - last)
      last = now
      const s = history
      const n = s.length
      if (n < 2) return
      const tLast = s[n - 1].t
      const k = Math.min(5, n - 1)
      const gap = Math.min(5000, Math.max(1000, (tLast - s[n - 1 - k].t) / k))
      // One interval behind real time, never past the newest sample
      const goalNow = still ? tLast : Math.min(Date.now() - gap, tLast)
      shownNow = shownNow === 0 || still ? goalNow : shownNow + (goalNow - shownNow) * (1 - Math.exp(-dt / 220))
      const span = Math.max(gap, Math.min(SPAN_MAX, shownNow - s[0].t))
      let a = 0
      while (a < n - 2 && s[a + 1].t <= shownNow - span) a++
      const vis = s.slice(a)
      let peak = 1
      for (const p of vis) peak = Math.max(peak, p.down, p.up)
      const goalTop = peak * 1.15
      // Rise quickly to a new peak, settle slowly after it leaves
      top = top === 0 || still ? goalTop : top + (goalTop - top) * (1 - Math.exp(-dt / (goalTop > top ? 120 : 900)))
      const xs = vis.map((p) => VW - ((shownNow - p.t) / span) * VW)
      const y = (v: number) => Math.max(1, VH - 2 - (v / top) * (VH - 8))
      const yd = vis.map((p) => y(p.down))
      const yu = vis.map((p) => y(p.up))
      const dn = monotone(xs, yd)
      const upc = monotone(xs, yu)
      downRef.current?.setAttribute('d', dn.d)
      upRef.current?.setAttribute('d', upc.d)
      areaRef.current?.setAttribute('d', `${dn.d}L${xs[xs.length - 1].toFixed(1)} ${VH}L${xs[0].toFixed(1)} ${VH}Z`)
      if (headDown.current) headDown.current.style.top = `${(curveAt(VW, xs, yd, dn.tan) / VH) * 100}%`
      if (headUp.current) headUp.current.style.top = `${(curveAt(VW, xs, yu, upc.tan) / VH) * 100}%`
      // The sample under the pointer changes as the curve scrolls past it
      const f = hoverRef.current
      let idx: number | null = null
      if (f !== null) {
        const at = shownNow - (1 - f) * span
        idx = 0
        for (let i = 1; i < n; i++) if (Math.abs(s[i].t - at) < Math.abs(s[idx].t - at)) idx = i
      }
      if (idx !== lastIdx) {
        lastIdx = idx
        setHoverIdx(idx)
      }
    }
    raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
  }, [ready, history])

  if (!ready) {
    return (
      <div className="mt-chart is-waiting">
        <svg viewBox={`0 0 ${VW} ${VH}`} preserveAspectRatio="none" aria-hidden="true">
          <line className="mt-chart-base" x1="0" x2={VW} y1={VH - 1} y2={VH - 1} />
        </svg>
        <span>{en ? 'Collecting the first samples…' : '正在采集最初的数据…'}</span>
      </div>
    )
  }
  const onMove = (e: PointerEvent<HTMLDivElement>) => {
    const r = box.current?.getBoundingClientRect()
    if (!r || r.width <= 0) return
    const f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width))
    hoverRef.current = f
    setHoverF(f)
  }
  const onLeave = () => {
    hoverRef.current = null
    setHoverF(null)
  }
  const h = hoverF !== null && hoverIdx !== null ? history[hoverIdx] : null
  const hx = (hoverF ?? 0) * 100
  return (
    <div className="mt-chart is-live" ref={box} onPointerMove={onMove} onPointerLeave={onLeave}>
      <svg viewBox={`0 0 ${VW} ${VH}`} preserveAspectRatio="none" role="img" aria-label={en ? 'Throughput over the last minutes' : '最近几分钟的吞吐'}>
        <defs>
          <clipPath id={clipId}>
            <rect x="0" y="-6" width={VW} height={VH + 6} />
          </clipPath>
        </defs>
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} className="mt-chart-grid" x1="0" x2={VW} y1={(VH * f).toFixed(1)} y2={(VH * f).toFixed(1)} />
        ))}
        <line className="mt-chart-base" x1="0" x2={VW} y1={VH - 1} y2={VH - 1} />
        <g clipPath={`url(#${clipId})`}>
          <path ref={areaRef} className="mt-chart-area" />
          <path ref={downRef} className="mt-chart-line is-rx" />
          <path ref={upRef} className="mt-chart-line is-tx" />
        </g>
      </svg>
      <i ref={headUp} className="mt-chart-head is-tx" />
      <i ref={headDown} className="mt-chart-head is-rx" />
      {h && (
        <>
          <i className="mt-chart-cross" style={{ left: `${hx}%` }} />
          <div className={`mt-chart-tip ${hx > 70 ? 'is-left' : ''}`} style={{ left: `${hx}%` }}>
            <time>{clock(h.t)}</time>
            <span><i className="is-rx" />{en ? 'Down' : '下行'} <b>{formatSpeed(h.down)}</b></span>
            <span><i className="is-tx" />{en ? 'Up' : '上行'} <b>{formatSpeed(h.up)}</b></span>
          </div>
        </>
      )}
    </div>
  )
}

/** Marks a scrolling list's top / bottom edge for a fade while there is more to scroll to. */
function useScrollFade(ref: RefObject<HTMLElement | null>, count: number) {
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () => {
      const more = el.scrollHeight - el.clientHeight > 2
      const top = more && el.scrollTop > 2
      const bottom = more && el.scrollTop + el.clientHeight < el.scrollHeight - 2
      el.dataset.fade = [top ? 'top' : '', bottom ? 'bottom' : ''].join(' ').trim()
    }
    update()
    el.addEventListener('scroll', update, { passive: true })
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(update) : null
    ro?.observe(el)
    return () => {
      el.removeEventListener('scroll', update)
      ro?.disconnect()
    }
  }, [ref, count])
}

export type HeroStat = {
  label: string
  value: string
  unit?: string
  sub?: string
  /** A status dot before the sub line */
  status?: 'good' | 'warning' | 'critical'
  small?: boolean
}

export type BundleNode = { name: string; index: number; online: boolean; ping?: ProbePingSeries[] }

export function FleetHero({
  down,
  up,
  formatSpeed,
  stats,
  latencies,
  offline,
  nodes,
  onOpen,
  en = false,
}: {
  down: number
  up: number
  formatSpeed: (bytesPerSec: number) => string
  /** The first is the online count (shown in the band); the rest go in the strip */
  stats: HeroStat[]
  /** Each online node's mean latency to its probe targets (undefined: no data yet). */
  latencies: Array<number | undefined>
  offline: number
  nodes: BundleNode[]
  onOpen?: (index: number) => void
  en?: boolean
}) {
  const history = useThroughputHistory(down, up)
  const listRef = useRef<HTMLUListElement>(null)
  useScrollFade(listRef, nodes.length)
  const [dv, du] = splitUnit(formatSpeed(useTween(down)))
  const [uv, uu] = splitUnit(formatSpeed(useTween(up)))
  const minutes = history.length > 1 ? Math.min(4, Math.max(1, Math.round((history[history.length - 1].t - history[0].t) / 60000))) : 0
  const [online, ...strip] = stats

  const counts = LATENCY_TIERS.map(() => 0)
  let noData = 0
  for (const ms of latencies) {
    const tier = latencyTier(ms)
    if (!tier) noData++
    else counts[LATENCY_TIERS.indexOf(tier)]++
  }
  const rows = [
    ...LATENCY_TIERS.map((t, i) => ({ key: t.label, color: t.css, name: t.name, range: t.label, n: counts[i], off: false })),
    { key: 'nodata', color: UNKNOWN_CSS, name: en ? 'No data' : '暂无数据', range: '', n: noData, off: false },
    { key: 'off', color: UNKNOWN_CSS, name: en ? 'Offline' : '离线', range: '', n: offline, off: true },
  ].filter((r) => r.n > 0 || (r.key !== 'nodata' && r.key !== 'off'))

  return (
    <div className="mt-summary">
      <section className="mt-band" aria-label={en ? 'Fleet now' : '集群现状'}>
        <div className="mt-band-main">
          <p className="mt-band-eyebrow">
            {en ? 'Live throughput' : '实时吞吐'}
            <span>{minutes > 0 ? (en ? `last ${minutes} min` : `最近 ${minutes} 分钟`) : en ? 'live' : '实时'}</span>
          </p>
          <div className="mt-band-figures">
            <div className="mt-band-fig">
              <em>↓ {en ? 'Down' : '下行'}</em>
              <strong>{dv}</strong>
              <small>{du}</small>
            </div>
            <div className="mt-band-fig is-tx">
              <em>↑ {en ? 'Up' : '上行'}</em>
              <strong>{uv}</strong>
              <small>{uu}</small>
            </div>
          </div>
          <ThroughputChart history={history} formatSpeed={formatSpeed} en={en} />
        </div>

        <div className="mt-band-side">
          {online && (
            <div className="mt-band-online">
              <em>{online.label}</em>
              <div>
                <strong>{online.value}</strong>
                {online.unit && <small>{online.unit}</small>}
                {online.sub && <span>{online.sub}</span>}
              </div>
            </div>
          )}
          <ul className="mt-bundle" ref={listRef} aria-label={en ? 'Every node as three fibre strands' : '每台节点的三根光纤'}>
            {nodes.map((n) => (
              <li key={n.index}>
                <button
                  type="button"
                  className={`mt-bundle-row ${n.online ? '' : 'is-off'}`}
                  onClick={onOpen ? () => onOpen(n.index) : undefined}
                  title={n.name}
                >
                  <span>{n.name}</span>
                  <StrandMark series={n.ping} online={n.online} width={56} />
                </button>
              </li>
            ))}
          </ul>
          <p className="mt-band-key">
            {en
              ? `${nodes.length} nodes · strands: 电信 / 联通 / 移动 top to bottom; colour = latency class, red tail = packet loss in the last hour`
              : `共 ${nodes.length} 台 · 三根光纤从上到下为电信、联通、移动：颜色为延迟等级，末端红色为最近一小时的丢包率`}
          </p>
        </div>
      </section>

      <div className="mt-strip">
        {strip.map((s) => (
          <section className={`mt-strip-cell ${s.small ? 'is-small' : ''}`} key={s.label}>
            <h3>{s.label}</h3>
            <div className="mt-strip-val">
              <strong>{s.value}</strong>
              {s.unit && <small>{s.unit}</small>}
            </div>
            {s.sub && (
              <p title={s.sub}>
                {s.status && <i className={`mt-status-dot is-${s.status}`} />}
                {s.sub}
              </p>
            )}
          </section>
        ))}
        <section className="mt-strip-cell mt-strip-classes">
          <h3>{en ? 'Latency classes' : '延迟分布'}</h3>
          <div className="mt-classes-bar" role="img" aria-label={en ? 'Nodes by latency class' : '各延迟等级的节点数'}>
            {rows.map((r) =>
              r.n > 0 ? (
                <i
                  key={r.key}
                  className={r.off ? 'is-off' : ''}
                  style={{ flexGrow: r.n, background: r.off ? undefined : r.color }}
                  title={`${r.name} · ${r.n}`}
                />
              ) : null,
            )}
          </div>
          <ul className="mt-classes-mini">
            {rows.map((r) => (
              <li key={r.key} className={r.n ? '' : 'is-zero'} title={r.range ? `${r.range} ms` : r.name}>
                <i className={r.off ? 'is-off' : ''} style={r.off ? undefined : { background: r.color }} />
                {r.name}
                <b>{r.n}</b>
              </li>
            ))}
          </ul>
        </section>
      </div>
    </div>
  )
}
