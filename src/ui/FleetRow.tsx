// A node's entry in the side panel next to the globe: status and name, then
// each carrier's latency (电信 / 联通 / 移动) as a number over a one-hour
// sparkline, then CPU, memory and throughput.
import { ExternalLink } from 'lucide-react'
import type { BackboneStation } from '../backbone/backbone-model'
import { formatSpeedCompact } from '../backbone/backbone-model'
import { latencyCss } from '../monitor/latency-palette'
import { pickLatencyRows } from './LatencyStrip'
import { Sparkline } from './Sparkline'
import { flagOf, levelOf, pct, secondsSince, shortDuration } from './format'

/** 电信 / 联通 / 移动 for the three carriers, else the probe's own name. */
export function carrierLabel(label: string, isp?: string): string {
  if (isp === 'telecom' || /电信|telecom/i.test(label)) return '电信'
  if (isp === 'unicom' || /联通|unicom/i.test(label)) return '联通'
  if (isp === 'mobile' || /移动|mobile/i.test(label)) return '移动'
  return label.length > 4 ? label.slice(0, 4) : label
}

function MiniBar({ label, percent }: { label: string; percent?: number }) {
  const p = percent === undefined ? undefined : Math.max(0, Math.min(100, percent))
  return (
    <span className={`mt-mini is-${levelOf(p)}`}>
      <em>{label}</em>
      <i><b style={{ width: `${p ?? 0}%` }} /></i>
      <span className="mt-num">{p === undefined ? '—' : `${Math.round(p)}%`}</span>
    </span>
  )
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
  const server = station.server
  const rows = down ? [] : pickLatencyRows(server?.ping)
  const since = down ? secondsSince(server?.last_seen) : undefined
  return (
    <div className={`mt-fleet-row ${down ? 'is-down' : ''} ${focused ? 'is-focus' : ''}`}>
      <div className="mt-fleet-top">
        <i className={`mt-fleet-dot ${down ? 'is-down' : ''}`} />
        <span className="mt-code" title={station.cityZh || station.city}>{station.code}</span>
        <span className="mt-flag">{flagOf(server?.region_country || station.country)}</span>
        <strong title={fullName}>{name}</strong>
        {server?.group && <span className="mt-fleet-group">{server.group}</span>}
        {onOpen && (
          <button type="button" className="mt-fleet-open" title="打开详情页" onClick={(e) => { e.stopPropagation(); onOpen() }}>
            <ExternalLink size={12} />
          </button>
        )}
      </div>

      {down ? (
        <div className="mt-fleet-offline">离线{since !== undefined ? ` · ${shortDuration(since)}前` : ''}</div>
      ) : rows.length > 0 ? (
        <div className="mt-fleet-lat">
          {rows.map((r) => {
            // The latency class shows as a dot and the sparkline; the figure stays in ink
            const color = latencyCss(r.current_ms)
            return (
              <div
                className="mt-fleet-cell"
                key={r.key || r.label}
                title={`${r.label} ${r.current_ms > 0 ? `${r.current_ms} ms` : '无响应'} · 最近一小时丢包 ${r.loss_pct}%`}
              >
                <div className="mt-fleet-cell-head">
                  <i className="mt-class-dot" style={{ background: color }} />
                  <em>{carrierLabel(r.label, r.isp)}</em>
                  <b className="mt-num">
                    {r.current_ms > 0 ? Math.round(r.current_ms) : '—'}
                    {r.current_ms > 0 && <small>ms</small>}
                  </b>
                  {r.loss_pct >= 1 && <span className="mt-loss mt-num">{Math.round(r.loss_pct)}%</span>}
                </div>
                <Sparkline buckets={r.buckets} color={color} height={18} />
              </div>
            )
          })}
        </div>
      ) : (
        <div className="mt-fleet-offline is-muted">暂无延迟数据</div>
      )}

      <div className="mt-fleet-bot">
        <MiniBar label="CPU" percent={down ? undefined : station.cpuPct} />
        <MiniBar label="内存" percent={down ? undefined : pct(server?.mem_used, server?.mem_total)} />
        <span className="mt-fleet-speed mt-num">
          {down ? '—' : <>↓{formatSpeedCompact(server?.download_speed ?? station.downloadSpeed)} <span>↑{formatSpeedCompact(server?.upload_speed ?? station.uploadSpeed)}</span></>}
        </span>
      </div>
    </div>
  )
}
