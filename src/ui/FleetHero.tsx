// The top of the cluster overview: live throughput with the last few minutes
// drawn under it, the fleet's figures, and how the nodes spread across the
// latency spectrum (the same colours the globe's lines use).
import { useEffect, useState } from 'react'
import { LATENCY_TIERS, latencyTier } from '../monitor/latency-palette'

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

function splitUnit(text: string): [string, string] {
  const i = text.lastIndexOf(' ')
  return i > 0 ? [text.slice(0, i), text.slice(i + 1)] : [text, '']
}

function ThroughputChart({ history }: { history: Sample[] }) {
  const W = 600
  const H = 72
  if (history.length < 2) {
    return (
      <svg className="mt-hero-chart is-waiting" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
        <line x1="0" x2={W} y1={H - 1} y2={H - 1} />
      </svg>
    )
  }
  const max = Math.max(1, ...history.map((s) => Math.max(s.down, s.up))) * 1.12
  const x = (i: number) => (i / (history.length - 1)) * W
  const y = (v: number) => H - 2 - (v / max) * (H - 6)
  const path = (key: 'down' | 'up') => history.map((s, i) => `${i ? 'L' : 'M'}${x(i).toFixed(1)} ${y(s[key]).toFixed(1)}`).join('')
  const down = path('down')
  const x0 = x(0).toFixed(1)
  return (
    <svg className="mt-hero-chart" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      {[0.25, 0.5, 0.75].map((f) => (
        <line key={f} className="mt-hero-grid" x1="0" x2={W} y1={(H * f).toFixed(1)} y2={(H * f).toFixed(1)} />
      ))}
      <path d={`${down}L${W} ${H}L${x0} ${H}Z`} fill="var(--mt-rx)" fillOpacity="0.2" />
      <path d={down} fill="none" stroke="var(--mt-rx)" strokeWidth="2.4" vectorEffect="non-scaling-stroke" />
      <path d={path('up')} fill="none" stroke="var(--mt-tx)" strokeWidth="2" strokeDasharray="5 4" vectorEffect="non-scaling-stroke" />
    </svg>
  )
}

/** A flat colour tile; plain is the page surface. */
export type HeroColor = 'green' | 'yellow' | 'violet' | 'pink' | 'amber' | 'plain'
export type HeroStat = { label: string; value: string; unit?: string; sub?: string; color?: HeroColor; small?: boolean }

export function FleetHero({
  down,
  up,
  formatSpeed,
  stats,
  latencies,
  offline,
  en = false,
}: {
  down: number
  up: number
  formatSpeed: (bytesPerSec: number) => string
  stats: HeroStat[]
  /** Each online node's mean latency to its probe targets (undefined: no data yet). */
  latencies: Array<number | undefined>
  offline: number
  en?: boolean
}) {
  const history = useThroughputHistory(down, up)
  const [dv, du] = splitUnit(formatSpeed(down))
  const [uv, uu] = splitUnit(formatSpeed(up))
  const minutes = history.length > 1 ? Math.max(1, Math.round((history[history.length - 1].t - history[0].t) / 60000)) : 0

  const counts = LATENCY_TIERS.map(() => 0)
  let noData = 0
  for (const ms of latencies) {
    const tier = latencyTier(ms)
    if (!tier) noData++
    else counts[LATENCY_TIERS.indexOf(tier)]++
  }
  const total = latencies.length + offline

  return (
    <section className="mt-hero" aria-label={en ? 'Fleet summary' : '集群概况'}>
      <div className="mt-hero-main">
        <div className="mt-eyebrow">
          {en ? 'Live throughput' : '实时吞吐'}
          <span>{minutes > 0 ? (en ? `last ${minutes} min` : `最近 ${minutes} 分钟`) : en ? 'collecting…' : '采集中…'}</span>
        </div>
        <div className="mt-hero-figures">
          <div className="mt-hero-fig is-rx">
            <em>↓ {en ? 'Down' : '下行'}</em>
            <strong className="mt-display">{dv}</strong>
            <small>{du}</small>
          </div>
          <div className="mt-hero-fig is-tx">
            <em>↑ {en ? 'Up' : '上行'}</em>
            <strong className="mt-display">{uv}</strong>
            <small>{uu}</small>
          </div>
        </div>
        <ThroughputChart history={history} />
      </div>

      <div className="mt-hero-side">
        <div className="mt-stats">
          {stats.map((s) => (
            <div className={`mt-stat is-${s.color ?? 'plain'} ${s.small ? 'is-small' : ''}`} key={s.label}>
              <em>{s.label}</em>
              <div className="mt-stat-val">
                <strong className="mt-display">{s.value}</strong>
                {s.unit && <small>{s.unit}</small>}
              </div>
              {s.sub && <span title={s.sub}>{s.sub}</span>}
            </div>
          ))}
        </div>

        <div className="mt-spectrum">
          <div className="mt-eyebrow">
            {en ? 'Latency spectrum' : '延迟分布'}
            <span>{en ? 'mean of each node’s probes' : '每台节点到各探测目标的平均延迟'}</span>
          </div>
          <div className="mt-spectrum-bar" role="img" aria-label={en ? 'Nodes by latency band' : '各延迟区间的节点数'}>
            {LATENCY_TIERS.map((t, i) =>
              counts[i] > 0 ? (
                <i key={t.label} style={{ flexGrow: counts[i], background: t.css }} title={`${t.label} ms · ${counts[i]}`} />
              ) : null,
            )}
            {noData > 0 && <i className="is-nodata" style={{ flexGrow: noData }} title={`${en ? 'No data' : '暂无数据'} · ${noData}`} />}
            {offline > 0 && <i className="is-off" style={{ flexGrow: offline }} title={`${en ? 'Offline' : '离线'} · ${offline}`} />}
            {total === 0 && <i className="is-nodata" style={{ flexGrow: 1 }} />}
          </div>
          <div className="mt-spectrum-legend mt-num">
            {LATENCY_TIERS.map((t, i) => (
              <span key={t.label} className={counts[i] ? '' : 'is-zero'}>
                <i style={{ background: t.css }} />
                {t.label}
                <b>{counts[i]}</b>
              </span>
            ))}
            {offline > 0 && (
              <span className="is-off">
                <i />
                {en ? 'Offline' : '离线'}
                <b>{offline}</b>
              </span>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}
