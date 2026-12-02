// The theme's signature mark: a node drawn as a three-core fibre cable cut
// through. The three cores sit in a triangle inside the jacket, one per carrier
// probe (电信 at the top, then 联通 and 移动 clockwise; or the node's first three
// probes). Each core is a solid dot in that probe's latency class colour. The
// thin neutral ring around it is the core's buffer; the probe's packet loss over
// the last hour shows on it as a red arc of that share (no arc = no loss). A grey
// dashed core has no data.
// The small centre is the cable's strength member: hollow and red when the node
// is offline.
import type { ProbePingSeries } from '../types'
import { UNKNOWN_CSS, latencyCss } from '../monitor/latency-palette'
import { pickLatencyRows } from './LatencyStrip'

// Core centres: top, lower right, lower left
const CORES: Array<[number, number]> = [
  [32, 18.5],
  [43.7, 38.75],
  [20.3, 38.75],
]
const CORE_R = 6.2
const BUFFER_R = 9.4

/** Packet loss over the last hour, 0–1. */
function lossShare(row: ProbePingSeries): number {
  return Math.max(0, Math.min(1, (row.loss_pct || 0) / 100))
}

export function FiberGlyph({
  series,
  online,
  size = 56,
  className = '',
  title,
}: {
  series?: ProbePingSeries[]
  online: boolean
  size?: number
  className?: string
  title?: string
}) {
  const rows = online ? pickLatencyRows(series) : []
  return (
    <svg className={`mt-fiber ${online ? '' : 'is-off'} ${className}`} width={size} height={size} viewBox="0 0 64 64" role="img" aria-label={title}>
      {title && <title>{title}</title>}
      <circle className="mt-fiber-jacket" cx="32" cy="32" r="29" />
      {CORES.map(([cx, cy], i) => {
        const row = rows[i]
        const live = !!row && row.current_ms > 0
        const loss = row ? lossShare(row) : 0
        const color = live ? latencyCss(row.current_ms) : UNKNOWN_CSS
        return (
          <g key={i} className="mt-fiber-unit" style={{ animationDelay: `${i * 80}ms` }}>
            <circle className="mt-fiber-buffer" cx={cx} cy={cy} r={BUFFER_R} />
            {row && loss > 0 && (
              <circle
                className="mt-fiber-loss"
                cx={cx}
                cy={cy}
                r={BUFFER_R}
                pathLength={100}
                // At least a short visible tick, so even 1 % loss shows
                style={{ strokeDasharray: `${Math.max(5, loss * 100).toFixed(1)} 100` }}
                transform={`rotate(-90 ${cx} ${cy})`}
              />
            )}
            <circle className={`mt-fiber-core ${live ? '' : 'is-empty'}`} cx={cx} cy={cy} r={CORE_R} style={live ? { fill: color } : undefined} />
          </g>
        )
      })}
      <circle className="mt-fiber-node" cx="32" cy="32" r="2.6" />
    </svg>
  )
}
