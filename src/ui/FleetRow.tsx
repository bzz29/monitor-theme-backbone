// A node's line in the side panel next to the globe: status, name, and its
// latency to each probe target in the latency colours, then load and throughput.
import { ExternalLink } from 'lucide-react'
import type { BackboneStation } from '../backbone/backbone-model'
import { formatSpeedCompact } from '../backbone/backbone-model'
import { DOWN_CSS, latencyCss } from '../monitor/latency-palette'
import { pickLatencyRows } from './LatencyStrip'
import { flagOf } from './format'

/** 电 / 联 / 移 for the three carriers, else the probe name's first two characters. */
function shortProbe(label: string, isp?: string): string {
  if (isp === 'telecom' || /电信|telecom/i.test(label)) return '电'
  if (isp === 'unicom' || /联通|unicom/i.test(label)) return '联'
  if (isp === 'mobile' || /移动|mobile/i.test(label)) return '移'
  return label.slice(0, 2)
}

export function FleetRow({
  station,
  name,
  fullName,
  down,
  focused,
  onOpen,
}: {
  station: BackboneStation
  name: string
  fullName: string
  down: boolean
  focused: boolean
  onOpen?: () => void
}) {
  const rows = down ? [] : pickLatencyRows(station.server?.ping)
  const avg = station.pingMs
  const statusColor = down ? DOWN_CSS : latencyCss(avg)
  return (
    <div className={`mt-fleet-row ${down ? 'is-down' : ''} ${focused ? 'is-focus' : ''}`}>
      <div className="mt-fleet-top">
        <i className="mt-fleet-dot" style={{ background: statusColor, boxShadow: `0 0 0 3px color-mix(in srgb, ${statusColor} 22%, transparent)` }} />
        <span className="mt-flag">{flagOf(station.server?.region_country || station.country)}</span>
        <strong title={fullName}>{name}</strong>
        <span className="mt-fleet-ms mt-num" style={{ color: statusColor }}>
          {down ? '离线' : typeof avg === 'number' && avg > 0 ? `${Math.round(avg)} ms` : '—'}
        </span>
      </div>
      {rows.length > 0 && (
        <div className="mt-fleet-probes mt-num">
          {rows.map((r) => (
            <span key={r.key || r.label} title={`${r.label} ${r.current_ms > 0 ? `${r.current_ms} ms` : '—'}${r.loss_pct > 0 ? ` · 丢包 ${r.loss_pct}%` : ''}`}>
              <em>{shortProbe(r.label, r.isp)}</em>
              <b style={{ color: latencyCss(r.current_ms) }}>{r.current_ms > 0 ? Math.round(r.current_ms) : '—'}</b>
              {r.loss_pct >= 1 && <i>{Math.round(r.loss_pct)}%</i>}
            </span>
          ))}
        </div>
      )}
      <div className="mt-fleet-bot mt-num">
        <span>CPU {station.cpuPct !== undefined && !down ? `${Math.round(station.cpuPct)}%` : '—'}</span>
        <span>{down ? '—' : formatSpeedCompact(station.uploadSpeed + station.downloadSpeed)}</span>
        {station.server?.group && <span className="mt-fleet-group">{station.server.group}</span>}
        {onOpen && (
          <button type="button" className="mt-fleet-open" title="打开详情页" onClick={(e) => { e.stopPropagation(); onOpen() }}>
            <ExternalLink size={11} />
          </button>
        )}
      </div>
    </div>
  )
}
