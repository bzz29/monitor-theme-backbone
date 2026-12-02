// A node's latency to its probe targets (三网 by default): per target, the
// latest round trip, the last hour as a strip of blocks, and the hour's loss.
// Each block's colour is the latency scale (src/monitor/latency-palette.ts);
// its strength says how it compares with the line's own usual latency, so a
// line that is always 180 ms still shows which minutes were slower than that.
import type { ProbePingSeries } from '../types'
import { selectTriIspPingSeries } from '../backbone/telemetry-widgets'
import { CRITICAL_CSS, latencyCss } from '../monitor/latency-palette'

/** The three carriers when the probes name them, else the first three probes. */
export function pickLatencyRows(series?: ProbePingSeries[], max = 3): ProbePingSeries[] {
  if (!series?.length) return []
  const tri = selectTriIspPingSeries(series)
  return (tri.length ? tri : series).slice(0, max)
}

/** A node's mean latest latency over its carrier probes; undefined when none answered. */
export function nodeLatency(series?: ProbePingSeries[]): number | undefined {
  const ms = pickLatencyRows(series).map((r) => r.current_ms).filter((v) => v > 0)
  return ms.length ? ms.reduce((a, b) => a + b, 0) / ms.length : undefined
}

const median = (xs: number[]) => {
  if (!xs.length) return 0
  const s = [...xs].sort((a, b) => a - b)
  return s.length % 2 ? s[s.length >> 1] : (s[(s.length >> 1) - 1] + s[s.length >> 1]) / 2
}

/** 0.45 the line's normal, up to 1 for clearly slower than usual. */
function strength(ms: number, typical: number): number {
  if (!typical) return 0.75
  const over = ms - typical
  const share = ms / typical
  if (share >= 1.25 && over >= 12) return 1
  if (share >= 1.1 && over >= 5) return 0.78
  return 0.5
}

function msText(row: ProbePingSeries): string {
  const last = row.buckets[row.buckets.length - 1]
  if (last && last.ms === 0 && last.loss >= 100) return '超时'
  return row.current_ms > 0 ? `${row.current_ms < 10 ? row.current_ms.toFixed(1) : Math.round(row.current_ms)} ms` : '—'
}

export function LatencyStrip({ series, className = '', max = 3 }: { series?: ProbePingSeries[]; className?: string; max?: number }) {
  const rows = max > 3 ? (series ?? []).slice(0, max) : pickLatencyRows(series, max)
  if (rows.length === 0) return null
  return (
    <div className={`mt-latency ${className}`}>
      {rows.map((row) => {
        const answered = row.buckets.filter((b) => b.ms > 0).map((b) => b.ms)
        const typical = median(answered)
        return (
          <div className="mt-latency-row" key={row.key || row.label}>
            <span className="mt-latency-name" title={row.label}>{row.label}</span>
            <span className="mt-latency-blocks" role="img" aria-label={`${row.label} 最近一小时延迟`}>
              {row.buckets.map((b, i) => {
                const empty = b.ms === 0 && b.loss === 0
                const down = b.ms === 0 && b.loss > 0
                const color = down ? CRITICAL_CSS : latencyCss(b.ms)
                return (
                  <i
                    key={i}
                    className={empty ? 'is-empty' : ''}
                    style={empty ? undefined : { background: color, opacity: down ? 0.9 : strength(b.ms, typical) }}
                  />
                )
              })}
            </span>
            <span className="mt-latency-ms mt-num"><i className="mt-class-dot" style={{ background: latencyCss(row.current_ms) }} />{msText(row)}</span>
            <span className={`mt-latency-loss mt-num ${row.loss_pct >= 5 ? 'is-hot' : row.loss_pct > 0 ? 'is-warn' : ''}`}>
              {row.loss_pct > 0 ? `${row.loss_pct < 1 ? row.loss_pct.toFixed(1) : Math.round(row.loss_pct)}%` : '0%'}
            </span>
          </div>
        )
      })}
    </div>
  )
}
