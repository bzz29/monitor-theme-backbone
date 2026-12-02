import type { ReactNode } from 'react'
import { levelOf } from './format'

/** A labelled usage bar: label and percentage on top, a hairline bar, the figures beneath. */
export function Meter({ label, hint, percent, detail }: { label: ReactNode; hint?: ReactNode; percent?: number; detail?: ReactNode }) {
  const level = levelOf(percent)
  return (
    <div className={`mt-meter is-${level}`}>
      <div className="mt-meter-head">
        <span className="mt-meter-label">{label}{hint && <em>{hint}</em>}</span>
        <span className="mt-meter-pct mt-num">{typeof percent === 'number' ? `${percent < 10 ? percent.toFixed(1) : Math.round(percent)}%` : '—'}</span>
      </div>
      <i className="mt-meter-track"><b style={{ width: `${Math.max(typeof percent === 'number' && percent > 0 ? 2 : 0, percent ?? 0)}%` }} /></i>
      {detail && <div className="mt-meter-detail mt-num">{detail}</div>}
    </div>
  )
}
