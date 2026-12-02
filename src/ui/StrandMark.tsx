// A node as three strands of fibre seen from the side, one per carrier probe:
// 电信 on top, 联通 in the middle, 移动 at the bottom (or the node's first three
// probes). Each strand is coloured by that probe's latency class; its packet
// loss over the last hour shows as a red tail at the strand's end (no tail = no
// loss). A faint pulse of light runs along each strand. A grey dashed strand
// has no data; an offline node shows three grey dashed strands.
import type { ProbePingSeries } from '../types'
import { UNKNOWN_CSS, latencyCss } from '../monitor/latency-palette'
import { pickLatencyRows } from './LatencyStrip'

const W = 64
const H = 26
const X0 = 4
const X1 = 60
const ROWS = [5, 13, 21]

export function StrandMark({
  series,
  online,
  width = 64,
  className = '',
  title,
}: {
  series?: ProbePingSeries[]
  online: boolean
  width?: number
  className?: string
  title?: string
}) {
  const rows = online ? pickLatencyRows(series) : []
  const height = (width / W) * H
  return (
    <svg className={`mt-strand ${online ? '' : 'is-off'} ${className}`} width={width} height={height} viewBox={`0 0 ${W} ${H}`} role="img" aria-label={title}>
      {title && <title>{title}</title>}
      {ROWS.map((y, i) => {
        const row = rows[i]
        const live = !!row && row.current_ms > 0
        const color = live ? latencyCss(row.current_ms) : UNKNOWN_CSS
        const loss = row ? Math.max(0, Math.min(1, (row.loss_pct || 0) / 100)) : 0
        // A short visible tail even for 1 % loss
        const tail = loss > 0 ? Math.max(4, loss * (X1 - X0)) : 0
        const end = X1 - tail
        return (
          <g key={y}>
            {live ? (
              <>
                <line className="mt-strand-line" x1={X0} x2={end} y1={y} y2={y} style={{ stroke: color }} />
                {tail > 0 && <line className="mt-strand-loss" x1={end + 2.5} x2={X1} y1={y} y2={y} />}
                <line className="mt-strand-light" x1={X0} x2={X1} y1={y} y2={y} pathLength={100} style={{ animationDelay: `${i * 0.7}s` }} />
              </>
            ) : (
              <line className="mt-strand-line is-empty" x1={X0} x2={X1} y1={y} y2={y} />
            )}
          </g>
        )
      })}
    </svg>
  )
}
