// The last hour of one probe as a small line: gaps where nothing answered, a
// red tick under each slot that lost packets. The vertical scale never shrinks
// below a few ms, so a steady 180 ms line stays flat instead of magnifying noise.
import { useId } from 'react'
import { DOWN_CSS } from '../monitor/latency-palette'

type Bucket = { ms: number; loss: number }

export function Sparkline({ buckets, color, height = 22, className = '' }: { buckets: Bucket[]; color: string; height?: number; className?: string }) {
  const gid = useId().replace(/:/g, '')
  const n = buckets.length
  const answered = buckets.filter((b) => b.ms > 0).map((b) => b.ms)
  const W = 100
  const H = height
  if (n < 2 || answered.length === 0) {
    return (
      <svg className={`mt-spark is-empty ${className}`} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
        <line x1="0" x2={W} y1={H - 2} y2={H - 2} />
      </svg>
    )
  }
  const lo0 = Math.min(...answered)
  const hi0 = Math.max(...answered)
  const range = Math.max(hi0 - lo0, 6, hi0 * 0.18)
  const mid = (hi0 + lo0) / 2
  const lo = Math.max(0, mid - range / 2)
  const x = (i: number) => (i / (n - 1)) * W
  const y = (ms: number) => H - 3 - ((ms - lo) / range) * (H - 6)

  // Line in runs of answered slots; the area under each run fades out
  let line = ''
  let area = ''
  let runStart = -1
  for (let i = 0; i <= n; i++) {
    const b = buckets[i]
    const ok = i < n && b.ms > 0
    if (ok) {
      const px = x(i).toFixed(2)
      const py = y(b.ms).toFixed(2)
      if (runStart < 0) {
        runStart = i
        line += `M${px} ${py}`
        area += `M${px} ${H}L${px} ${py}`
      } else {
        line += `L${px} ${py}`
        area += `L${px} ${py}`
      }
    } else if (runStart >= 0) {
      area += `L${x(i - 1).toFixed(2)} ${H}Z`
      runStart = -1
    }
  }
  const lossW = W / n
  return (
    <svg className={`mt-spark ${className}`} viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" aria-hidden="true">
      <defs>
        <linearGradient id={`sg${gid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={color} stopOpacity="0.32" />
          <stop offset="1" stopColor={color} stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={area} fill={`url(#sg${gid})`} />
      <path d={line} fill="none" stroke={color} strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      {buckets.map((b, i) =>
        b.loss > 0 ? (
          <rect key={i} x={x(i) - lossW / 2} y={H - 2} width={lossW * 0.8} height="2" fill={DOWN_CSS} opacity={Math.min(1, 0.35 + b.loss / 50)} />
        ) : null,
      )}
    </svg>
  )
}
