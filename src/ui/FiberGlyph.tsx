// The theme's signature mark: a node drawn as the cross-section of a fibre
// cable. Three cores, outermost first, are the node's three carrier probes
// (电信 / 联通 / 移动, or its first three probes): each core is coloured by that
// probe's latency class and drawn as far round as the share of the last hour
// the probe answered. The centre is the node itself: lit when online, hollow
// when offline. A grey dashed core has no data.
import type { ProbePingSeries } from '../types'
import { UNKNOWN_CSS, latencyCss } from '../monitor/latency-palette'
import { pickLatencyRows } from './LatencyStrip'

const RADII = [22, 15.5, 9]

function answeredShare(row: ProbePingSeries): number {
  const slots = row.buckets.filter((b) => b.ms > 0 || b.loss > 0)
  if (!slots.length) return row.current_ms > 0 ? 1 : 0
  return slots.filter((b) => b.ms > 0).length / slots.length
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
    <svg
      className={`mt-fiber ${online ? '' : 'is-off'} ${className}`}
      width={size}
      height={size}
      viewBox="0 0 64 64"
      role="img"
      aria-label={title}
    >
      {title && <title>{title}</title>}
      <circle className="mt-fiber-jacket" cx="32" cy="32" r="29" />
      {RADII.map((r, i) => {
        const row = rows[i]
        const share = row ? answeredShare(row) : 0
        const color = row && row.current_ms > 0 ? latencyCss(row.current_ms) : UNKNOWN_CSS
        return (
          <g key={r}>
            <circle className="mt-fiber-track" cx="32" cy="32" r={r} />
            {row && share > 0 ? (
              <circle
                className="mt-fiber-core"
                cx="32"
                cy="32"
                r={r}
                pathLength={100}
                style={{ stroke: color, strokeDasharray: `${(share * 100).toFixed(1)} 100`, animationDelay: `${i * 90}ms` }}
                transform="rotate(-90 32 32)"
              />
            ) : (
              <circle className="mt-fiber-core is-empty" cx="32" cy="32" r={r} />
            )}
          </g>
        )
      })}
      <circle className="mt-fiber-node" cx="32" cy="32" r="3.6" />
    </svg>
  )
}
