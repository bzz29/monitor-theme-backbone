// One node at a glance, in the figures monitor reports: status, the four
// usage bars, throughput and totals, latency to the probe targets, and what it
// costs. Shared by the overview grid and the card that opens when a node is
// clicked on the globe, map or radar.
//
// The theme's signature mark heads every card: the node drawn as the
// cross-section of a fibre cable (see FiberGlyph).
import type { KeyboardEvent, ReactNode } from 'react'
import { ArrowDown, ArrowUp, ChevronRight, X } from 'lucide-react'
import type { ProbeServer } from '../types'
import { useNetworkSpeed } from '../use-network-speed'
import { formatBytes, trafficBase } from '../traffic-units'
import { CYCLE_LABELS, isPermanent } from '../renewal'
import { computeRemainingValue, formatMoney } from '../value'
import { money } from '../money'
import { resolveServerGeo } from '../backbone/backbone-model'
import { flagOf, pct, secondsSince, shortDuration } from './format'
import { Meter } from './Meter'
import { LatencyStrip } from './LatencyStrip'
import { FiberGlyph } from './FiberGlyph'

type Lang = 'zh' | 'en'


function expiryText(server: ProbeServer, en: boolean): { text: string; tone: '' | 'is-warn' | 'is-hot' } | null {
  if (isPermanent(server)) return { text: en ? 'Lifetime' : '永久', tone: '' }
  const days = server.expires_in_days
  if (typeof days !== 'number') return null
  if (days < 0) return { text: en ? `Expired ${-days}d` : `已过期 ${-days} 天`, tone: 'is-hot' }
  if (days === 0) return { text: en ? 'Due today' : '今天到期', tone: 'is-hot' }
  return { text: en ? `${days}d left` : `${days} 天后到期`, tone: days <= 14 ? 'is-warn' : '' }
}

export function StatusPill({ server, en = false }: { server: ProbeServer; en?: boolean }) {
  if (!server.online) {
    const since = secondsSince(server.last_seen)
    return <span className="mt-pill is-down"><i />{en ? 'Offline' : '离线'}{since !== undefined ? ` ${shortDuration(since, en)}` : ''}</span>
  }
  return <span className="mt-pill is-up"><i />{server.uptime !== undefined ? shortDuration(server.uptime, en) : en ? 'Online' : '在线'}</span>
}

export function NodeCardHeader({ server, index, en = false, actions }: { server: ProbeServer; index: number; en?: boolean; actions?: ReactNode }) {
  const geo = resolveServerGeo(server)
  const expiry = expiryText(server, en)
  const virt = server.virt ? (server.virt === 'none' ? (en ? 'Bare metal' : '物理机') : server.virt) : undefined
  const sub = [en ? geo.city : geo.cityZh, virt, server.arch, server.group].filter(Boolean).join(' · ')
  return (
    <header className="mt-card-head">
      <div className="mt-card-id">
        <div className="mt-card-title">
          <span className="mt-flag" aria-hidden="true">{flagOf(server.region_country)}</span>
          <h3 title={server.name}>{server.name || `${en ? 'Node' : '节点'} ${index + 1}`}</h3>
        </div>
        {sub && <div className="mt-card-sub">{sub}</div>}
        <div className="mt-card-status">
          <StatusPill server={server} en={en} />
          {expiry && <span className={`mt-expiry ${expiry.tone}`}>{expiry.text}</span>}
        </div>
      </div>
      <FiberGlyph
        series={server.ping}
        online={!!server.online}
        size={60}
        title={en ? 'Cable cross-section: one core per carrier probe (top, lower right, lower left); colour = latency class, red arc = packet loss' : '光缆截面：上为电信、右下联通、左下移动；颜色为延迟等级，红色弧线为最近一小时的丢包率'}
      />
      {actions && <div className="mt-card-actions">{actions}</div>}
    </header>
  )
}

/** CPU, memory, disk and traffic as usage bars. */
export function NodeMeters({ server, lang = 'zh', className = '' }: { server: ProbeServer; lang?: Lang; className?: string }) {
  const en = lang === 'en'
  const base = trafficBase(server)
  const trafficUsed = server.traffic_used ?? 0
  return (
    <div className={`mt-meters ${className}`}>
        <Meter
          label="CPU"
          hint={server.cpu_cores ? `${server.cpu_cores} ${en ? 'cores' : '核'}` : undefined}
          percent={server.online ? server.cpu_pct : undefined}
          detail={server.loadavg ? `${en ? 'Load' : '负载'} ${server.loadavg}` : '—'}
        />
        <Meter
          label={en ? 'Memory' : '内存'}
          percent={pct(server.mem_used, server.mem_total)}
          detail={server.mem_total ? `${formatBytes(server.mem_used)} / ${formatBytes(server.mem_total)}` : '—'}
        />
        <Meter
          label={en ? 'Disk' : '硬盘'}
          percent={pct(server.disk_used, server.disk_total)}
          detail={server.disk_total ? `${formatBytes(server.disk_used)} / ${formatBytes(server.disk_total)}` : '—'}
        />
        <Meter
          label={en ? 'Traffic' : '流量'}
          percent={server.traffic_limit ? pct(trafficUsed, server.traffic_limit) : undefined}
          detail={`${formatBytes(trafficUsed, base)} / ${server.traffic_limit ? formatBytes(server.traffic_limit, base) : en ? 'unmetered' : '不限'}`}
        />
    </div>
  )
}

/** Current throughput and lifetime totals (totals in the provider's unit). */
export function NodeNet({ server, className = '' }: { server: ProbeServer; className?: string }) {
  const speed = useNetworkSpeed()
  const base = trafficBase(server)
  return (
    <div className={`mt-net mt-num ${className}`}>
      <span className="is-rx"><ArrowDown size={12} />{speed(server.download_speed ?? 0)}</span>
      <span className="is-tx"><ArrowUp size={12} />{speed(server.upload_speed ?? 0)}</span>
      <span className="mt-net-total"><ArrowDown size={11} />{formatBytes(server.cumulative_down, base)}</span>
      <span className="mt-net-total"><ArrowUp size={11} />{formatBytes(server.cumulative_up, base)}</span>
    </div>
  )
}

export function NodeCardBody({ server, lang = 'zh' }: { server: ProbeServer; lang?: Lang }) {
  const en = lang === 'en'
  const remaining = computeRemainingValue(server)
  const price = typeof server.renewal_price === 'number'
    ? `${money(server.renewal_price, server.renewal_currency || 'CNY', 2)}${server.renewal_cycle ? ` / ${CYCLE_LABELS[server.renewal_cycle]}` : ''}`
    : null
  return (
    <>
      <NodeMeters server={server} lang={lang} />
      <NodeNet server={server} />
      <LatencyStrip series={server.online ? server.ping : undefined} />

      {(price || remaining) && (
        <footer className="mt-card-foot mt-num">
          <span>{price ?? ''}</span>
          {remaining && <span>{en ? 'Left ' : '剩余 '}{formatMoney(remaining.value, remaining.currency, remaining.isCny, true)}</span>}
        </footer>
      )}
    </>
  )
}

/** The overview grid's card: the whole card opens the node's page. */
export function NodeCard({ server, index, lang = 'zh', onOpen }: { server: ProbeServer; index: number; lang?: Lang; onOpen: () => void }) {
  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      onOpen()
    }
  }
  return (
    <article className={`mt-card ${server.online ? '' : 'is-offline'}`} role="button" tabIndex={0} onClick={onOpen} onKeyDown={onKey}>
      <NodeCardHeader server={server} index={index} en={lang === 'en'} />
      <NodeCardBody server={server} lang={lang} />
    </article>
  )
}

/** The card a click on the globe, map or radar opens: the same figures, a link to the node's page. */
export function NodeInfoPopover({ server, index, lang = 'zh', onOpen, onClose }: { server: ProbeServer; index: number; lang?: Lang; onOpen: () => void; onClose: () => void }) {
  const en = lang === 'en'
  return (
    <div className="mt-popover mt-card" role="dialog" aria-label={server.name}>
      <NodeCardHeader
        server={server}
        index={index}
        en={en}
        actions={<button type="button" className="mt-icon-btn" onClick={onClose} aria-label={en ? 'Close' : '关闭'}><X size={14} /></button>}
      />
      <NodeCardBody server={server} lang={lang} />
      <button type="button" className="mt-open-btn" onClick={onOpen}>
        {en ? 'Open details' : '查看详情'} <ChevronRight size={14} />
      </button>
    </div>
  )
}
