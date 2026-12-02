// The top of the cluster overview, set like a poster:
//   1. a Klein-blue band: live throughput in very large figures over its curve,
//      the online count, and the whole fleet as a list of fibre strands
//      (one StrandMark per node; click a row to open that node),
//   2. a ruled strip: traffic this cycle, monthly cost, renewals due, and the
//      latency classes.
import { useEffect, useRef, useState, type PointerEvent } from 'react'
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

function ThroughputChart({ history, formatSpeed, en }: { history: Sample[]; formatSpeed: (b: number) => string; en: boolean }) {
  const W = 600
  const H = 120
  const [hover, setHover] = useState<number | null>(null)
  const box = useRef<SVGSVGElement>(null)
  if (history.length < 2) {
    return (
      <div className="mt-chart is-waiting">
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
          <line className="mt-chart-base" x1="0" x2={W} y1={H - 1} y2={H - 1} />
        </svg>
        <span>{en ? 'Collecting the first samples…' : '正在采集最初的数据…'}</span>
      </div>
    )
  }
  const max = Math.max(1, ...history.map((s) => Math.max(s.down, s.up))) * 1.15
  const x = (i: number) => (i / (history.length - 1)) * W
  const y = (v: number) => H - 2 - (v / max) * (H - 8)
  const path = (key: 'down' | 'up') => history.map((s, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(s[key]).toFixed(1)}`).join('')
  const down = path('down')
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const r = box.current?.getBoundingClientRect()
    if (!r || r.width <= 0) return
    const f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width))
    setHover(Math.round(f * (history.length - 1)))
  }
  const idx = hover !== null ? Math.min(hover, history.length - 1) : null
  const h = idx !== null ? history[idx] : null
  const hx = idx !== null ? (idx / (history.length - 1)) * 100 : 0
  return (
    <div className="mt-chart">
      <svg
        ref={box}
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        role="img"
        aria-label={en ? 'Throughput over the last minutes' : '最近几分钟的吞吐'}
        onPointerMove={onMove}
        onPointerLeave={() => setHover(null)}
      >
        {[0.25, 0.5, 0.75].map((f) => (
          <line key={f} className="mt-chart-grid" x1="0" x2={W} y1={(H * f).toFixed(1)} y2={(H * f).toFixed(1)} />
        ))}
        <line className="mt-chart-base" x1="0" x2={W} y1={H - 1} y2={H - 1} />
        <path className="mt-chart-area" d={`${down}L${W} ${H}L0 ${H}Z`} />
        <path className="mt-chart-line is-rx" d={down} />
        <path className="mt-chart-line is-tx" d={path('up')} />
      </svg>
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
  const [dv, du] = splitUnit(formatSpeed(useTween(down)))
  const [uv, uu] = splitUnit(formatSpeed(useTween(up)))
  const minutes = history.length > 1 ? Math.max(1, Math.round((history[history.length - 1].t - history[0].t) / 60000)) : 0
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
              </div>
              {online.sub && <span>{online.sub}</span>}
            </div>
          )}
          <ul className="mt-bundle" aria-label={en ? 'Every node as three fibre strands' : '每台节点的三根光纤'}>
            {nodes.map((n) => (
              <li key={n.index}>
                <button
                  type="button"
                  className={`mt-bundle-row ${n.online ? '' : 'is-off'}`}
                  onClick={onOpen ? () => onOpen(n.index) : undefined}
                  title={n.name}
                >
                  <span>{n.name}</span>
                  <StrandMark series={n.ping} online={n.online} width={64} />
                </button>
              </li>
            ))}
          </ul>
          <p className="mt-band-key">
            {en
              ? 'Three strands per node: 电信 / 联通 / 移动 top to bottom; colour = latency class, red tail = packet loss in the last hour'
              : '每台节点三根光纤，从上到下为电信、联通、移动：颜色为延迟等级，末端红色为最近一小时的丢包率'}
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
