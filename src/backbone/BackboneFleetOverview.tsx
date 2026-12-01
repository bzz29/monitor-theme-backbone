import { useMemo, useState } from 'react'
import {
  Activity,
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  BarChart3,
  CalendarClock,
  Cpu,
  ExternalLink,
  Flame,
  HardDrive,
  HeartPulse,
  LayoutGrid,
  List,
  MemoryStick,
  Network,
  Search,
  Server,
  Sparkles,
  Wallet,
} from 'lucide-react'
import type { ForwardChainData, ProbePayload, ProbeServer } from '../types'
import { computeMonthlyTrafficCost, computeRemainingValue, formatMoney } from '../value'
import { CYCLE_LABELS, expiryTimestamp, isPermanent, monthlyPrice, renewalPrice, upcomingExpiries } from '../renewal'
import { addMoney, formatTotals, money, scaleMoney, type MoneyTotals } from '../money'
import { formatBytes, trafficBase } from '../traffic-units'
import { useDailyTraffic } from '../monitor/use-daily'
import { averageLatency, percentage, resourcePercentage, serverHealth } from '../server-health'
import { classifyServer, type ServerCategoryKey } from '../server-categories'
import { ProviderLogo } from '../ProviderLogo'
import { useNetworkSpeed } from '../use-network-speed'
import { resolveServerGeo } from './backbone-model'
import { countryFlag, resolveCarrierProfile } from './carrier-tier'
import { displayChainLabel } from './telemetry-widgets'
import { useBackboneUi } from './backbone-i18n'
import { openServerDetail } from '../server-detail-route'

export type FleetOverviewTab = 'nodes' | 'traffic' | 'billing' | 'insights' | 'forward'
type OverviewSort = 'default' | 'health' | 'latency' | 'traffic' | 'expiry' | 'cost'

interface BackboneFleetOverviewProps {
  data: ProbePayload
  privacyMode: boolean
  initialTab?: FleetOverviewTab
}

// monitor：单台节点的流量按它服务商的进制（traffic_base）显示，见 traffic-units.ts
const fmtBytes = formatBytes

function fmtUptime(sec?: number, en = false): string {
  if (!sec || sec <= 0) return '—'
  const d = Math.floor(sec / 86400)
  const h = Math.floor((sec % 86400) / 3600)
  if (d > 0) return en ? `${d}d ${h}h` : `${d}天 ${h}时`
  const m = Math.floor((sec % 3600) / 60)
  return en ? `${h}h ${m}m` : `${h}时 ${m}分`
}


function serverExpiryDays(server: ProbeServer, now = Date.now()): number | null {
  const ts = expiryTimestamp(server)
  if (ts === undefined) return null
  return Math.ceil((ts - now) / 86400000)
}

/** Compact 1h TCP/UDP sparkline using real controller conn_history (zero synthetic data). */
function MiniConnSparkline({ tcp, udp }: { tcp?: (number | null)[]; udp?: (number | null)[] }) {
  const pts = useMemo(() => {
    const tArr = tcp || []
    const uArr = udp || []
    const len = Math.max(tArr.length, uArr.length)
    if (len < 2) return null
    const allVals = [...tArr, ...uArr].filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0)
    if (!allVals.length) return null
    const maxV = Math.max(1, ...allVals)
    const toPath = (arr: (number | null)[]) => {
      let d = ''
      let open = false
      for (let i = 0; i < arr.length; i++) {
        const v = arr[i]
        if (v === null || v === undefined || !Number.isFinite(v)) {
          open = false
          continue
        }
        const x = (i / (len - 1)) * 72
        const y = 18 - (v / maxV) * 15
        d += `${open ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)} `
        open = true
      }
      return d.trim()
    }
    return { tcpPath: toPath(tArr), udpPath: toPath(uArr) }
  }, [tcp, udp])

  if (!pts || (!pts.tcpPath && !pts.udpPath)) return null
  return (
    <svg className="bfo-conn-spark" width="72" height="20" viewBox="0 0 72 20" aria-label="1h TCP/UDP connections">
      {pts.udpPath && <path d={pts.udpPath} fill="none" stroke="#a78bfa" strokeWidth="1.2" opacity="0.7" />}
      {pts.tcpPath && <path d={pts.tcpPath} fill="none" stroke="#38bdf8" strokeWidth="1.5" />}
    </svg>
  )
}

/**
 * 全集群每日流量：monitor 只公开当天的计数，打开这个标签页时按每台节点的历史网速推算最近
 * 30 天并相加（/api/daily），推算结果到达前先显示实时数据里已有的天数。
 */
function FleetDailyTraffic({ fallback }: { fallback: Array<{ date: string; uplink: number; downlink: number; total: number }> }) {
  const rebuilt = useDailyTraffic('all')
  return <DailyTrafficBars rows={rebuilt ?? fallback} estimated={!!rebuilt} />
}

/** Stacked Uplink + Downlink Daily Traffic Bar Chart (shared by Fleet Traffic tab & Detail drawer). */
export function DailyTrafficBars({
  rows,
  title,
  estimated,
  base = 1024,
}: {
  rows: Array<{ date: string; uplink: number; downlink: number; total: number }>
  title?: string
  estimated?: boolean
  /** One node's provider unit (traffic_base); fleet totals stay in 1024s. */
  base?: 1000 | 1024
}) {
  const fmtBytes = (n?: number) => formatBytes(n, base)
  const { t } = useBackboneUi()
  const [windowSize, setWindowSize] = useState<'7d' | '30d'>('7d')
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)

  const visible = useMemo(() => {
    const sorted = [...rows].sort((a, b) => a.date.localeCompare(b.date))
    return windowSize === '7d' ? sorted.slice(-7) : sorted.slice(-30)
  }, [rows, windowSize])

  const maxTotal = useMemo(() => Math.max(1, ...visible.map((r) => Math.max(r.total, r.uplink + r.downlink))), [visible])
  const sumUp = useMemo(() => visible.reduce((s, r) => s + r.uplink, 0), [visible])
  const sumDown = useMemo(() => visible.reduce((s, r) => s + r.downlink, 0), [visible])
  const hovered = hoverIdx !== null ? visible[hoverIdx] : null

  if (!rows.length) {
    return <div className="bfo-empty">{t('noDailyTraffic')}</div>
  }

  return (
    <div className="bfo-daily-chart">
      <div className="bfo-dc-head">
        <div className="bfo-dc-summary bb-mono">
          {title && <strong>{title}</strong>}
          <span className="is-up">↑ {fmtBytes(sumUp)}</span>
          <span className="is-down">↓ {fmtBytes(sumDown)}</span>
          <span className="is-tot">{t('total')} {fmtBytes(sumUp + sumDown)}</span>
          {estimated && <em className="bfo-est-tag">{t('estTrafficHint')}</em>}
        </div>
        {rows.length > 7 && (
          <div className="bfo-seg-pills">
            <button type="button" className={windowSize === '7d' ? 'is-active' : ''} onClick={() => setWindowSize('7d')}>{t('days7')}</button>
            <button type="button" className={windowSize === '30d' ? 'is-active' : ''} onClick={() => setWindowSize('30d')}>{t('days30')}</button>
          </div>
        )}
      </div>

      {hovered && (
        <div className="bfo-dc-hover bb-mono">
          <strong>{hovered.date}</strong>
          <span className="is-up">↑ {fmtBytes(hovered.uplink)}</span>
          <span className="is-down">↓ {fmtBytes(hovered.downlink)}</span>
          <span>{t('total')} {fmtBytes(hovered.total || hovered.uplink + hovered.downlink)}</span>
        </div>
      )}

      <div className="bfo-dc-bars" onMouseLeave={() => setHoverIdx(null)}>
        {visible.map((row, idx) => {
          const tot = Math.max(row.total, row.uplink + row.downlink)
          const hPct = Math.max(3, (tot / maxTotal) * 100)
          const upRatio = tot > 0 ? (row.uplink / tot) * 100 : 50
          return (
            <div
              key={row.date}
              className={`bfo-dc-col ${hoverIdx === idx ? 'is-hover' : ''}`}
              onMouseEnter={() => setHoverIdx(idx)}
            >
              <div className="bfo-dc-track">
                <div className="bfo-dc-stack" style={{ height: `${hPct}%` }}>
                  <div className="bfo-dc-up" style={{ height: `${upRatio}%` }} />
                  <div className="bfo-dc-down" style={{ height: `${100 - upRatio}%` }} />
                </div>
              </div>
              <span className="bfo-dc-date bb-mono">{row.date.slice(5)}</span>
            </div>
          )
        })}
      </div>
    </div>
  )
}

/** 24h 72-Cell SLA Strip + Forward Trend + Branch Routes + Pairwise Latency Matrix */
function ForwardChainMonitorCard({
  chain,
  idx,
  privacyMode,
}: {
  chain: ForwardChainData
  idx: number
  privacyMode: boolean
}) {
  const { t } = useBackboneUi()
  const formatSpeed = useNetworkSpeed()
  const label = displayChainLabel(chain.name, privacyMode, idx)
  const cells = (chain.cells || '').trim()
  const availPct =
    typeof chain.availability_24h === 'number' && Number.isFinite(chain.availability_24h)
      ? Math.round(chain.availability_24h * 1000) / 10
      : null

  // Collect pairwise matrix entries (`ups`) if controller enabled full forward matrix
  const matrixGroups = useMemo(() => {
    const out: Array<{
      groupName: string
      rows: Array<{ from: string; ups: Array<{ name: string; ms: number | null; loss_pct?: number; healthy?: boolean | null }> }>
    }> = []
    for (const g of chain.groups || []) {
      const withUps = (g.servers || []).filter((s) => Array.isArray(s.ups) && s.ups.length > 0)
      if (withUps.length > 0) {
        out.push({
          groupName: g.name,
          rows: withUps.map((s) => ({ from: s.name, ups: s.ups! })),
        })
      }
    }
    return out
  }, [chain.groups])

  // Mini SVG trend for end-to-end latency & packet loss
  const trendSvg = useMemo(() => {
    const tr = (chain.trend || []).filter((b) => Number.isFinite(b.e2e_ms))
    if (tr.length < 2) return null
    const validMs = tr.map((b) => b.e2e_ms).filter((v) => v > 0)
    const maxMs = Math.max(20, ...(validMs.length ? validMs : [20])) * 1.15
    const W = 420
    const H = 68
    let d = ''
    let open = false
    const lossBars: Array<{ x: number; h: number }> = []
    tr.forEach((b, i) => {
      const x = (i / (tr.length - 1)) * W
      if (b.loss > 0) {
        lossBars.push({ x, h: Math.min(H - 6, (b.loss / 100) * (H - 8)) })
      }
      if (b.e2e_ms > 0) {
        const y = H - 6 - (b.e2e_ms / maxMs) * (H - 14)
        d += `${open ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)} `
        open = true
      } else {
        open = false
      }
    })
    return { W, H, path: d.trim(), lossBars, maxMs: Math.round(maxMs) }
  }, [chain.trend])

  return (
    <article className="bfo-fwd-card">
      <header className="bfo-fwd-head">
        <div className="bfo-fwd-title">
          <Network size={14} />
          <h3>{label}</h3>
          <span className={`bfo-sla-pill bb-mono ${chain.loss_pct >= 5 ? 'is-down' : chain.loss_pct > 0 ? 'is-warn' : 'is-ok'}`}>
            {chain.end_to_end_ms > 0 ? `${chain.end_to_end_ms.toFixed(1)} ms` : '—'}
            {chain.loss_pct > 0 ? ` · ${chain.loss_pct.toFixed(1)}% loss` : ''}
          </span>
        </div>
        <div className="bfo-fwd-meta bb-mono">
          {availPct !== null && (
            <span className={availPct >= 99 ? 'is-ok' : availPct >= 95 ? 'is-warn' : 'is-down'}>
              {t('avail24h')} {availPct.toFixed(1)}%
            </span>
          )}
          {typeof chain.jitter_ms === 'number' && Number.isFinite(chain.jitter_ms) && (
            <span>{t('jitter')} ±{chain.jitter_ms.toFixed(1)} ms</span>
          )}
          {(chain.speed_up || chain.speed_down) ? (
            <span>↑ {formatSpeed(chain.speed_up || 0)} · ↓ {formatSpeed(chain.speed_down || 0)}</span>
          ) : null}
        </div>
      </header>

      {/* 24h 72-Cell Availability Bar (20 min per cell: o=ok, d=degraded, b=broken, n=no data) */}
      {cells.length > 0 && (
        <div className="bfo-cells-wrap" aria-label="24h SLA status strip">
          <div className="bfo-cells-bar">
            {Array.from(cells).map((ch, i) => {
              const cls = ch === 'o' ? 'is-ok' : ch === 'd' ? 'is-warn' : ch === 'b' ? 'is-down' : 'is-empty'
              return <i key={i} className={cls} title={`#${i + 1}: ${ch === 'o' ? 'OK' : ch === 'd' ? 'Degraded' : ch === 'b' ? 'Down' : 'No data'}`} />
            })}
          </div>
          <div className="bfo-cells-axis bb-mono">
            <span>24h ago</span>
            <span>12h</span>
            <span>Now</span>
          </div>
        </div>
      )}

      {/* Multi-hop Groups Summary */}
      <div className="bfo-fwd-hops">
        {(chain.groups || []).map((g, gi) => (
          <div key={`${g.name}-${gi}`} className="bfo-fwd-group">
            <span className="bfo-fg-role bb-mono">{g.role.toUpperCase()}</span>
            <strong>{privacyMode ? `Group #${gi + 1}` : g.name}</strong>
            <div className="bfo-fg-nodes">
              {(g.servers || []).map((s, si) => (
                <span key={`${s.name}-${si}`} className={`bfo-fg-node bb-mono ${s.healthy ? 'is-ok' : 'is-down'}`}>
                  {privacyMode ? `N-${gi + 1}.${si + 1}` : s.name}
                  {s.to_next_ms > 0 ? ` ${s.to_next_ms}ms` : ''}
                  {s.route ? ` [${s.route}]` : ''}
                </span>
              ))}
            </div>
          </div>
        ))}
      </div>

      {/* Branch Route Selection (v0.5.6-beta.4+) */}
      {chain.routes && chain.routes.length > 0 && (
        <div className="bfo-fwd-sub">
          <div className="bfo-sub-label">{t('branchRoutes')}{chain.route_policy ? ` · ${chain.route_policy}` : ''}</div>
          <div className="bfo-routes-grid">
            {chain.routes.map((rt, ri) => (
              <div key={`${rt.name}-${ri}`} className={`bfo-route-tile ${rt.selected ? 'is-selected' : ''}`}>
                <div className="bfo-rt-head">
                  <strong>{rt.name}</strong>
                  <span className="bb-mono">{rt.selected ? t('activeRoute') : t('backupRoute')}</span>
                </div>
                <div className="bfo-rt-meta bb-mono">
                  <span>{rt.latency_ms > 0 ? `${rt.latency_ms.toFixed(1)} ms` : '—'}</span>
                  <span>{rt.loss_pct.toFixed(1)}% loss</span>
                  {rt.via.length > 0 && <span>via {privacyMode ? `${rt.via.length} hops` : rt.via.join(' → ')}</span>}
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Pairwise Full Latency Matrix (v0.6.2+) */}
      {matrixGroups.length > 0 && (
        <div className="bfo-fwd-sub">
          <div className="bfo-sub-label">{t('pairMatrix')}</div>
          {matrixGroups.map((mg, mi) => {
            const cols = [...new Set(mg.rows.flatMap((r) => r.ups.map((u) => u.name)))]
            return (
              <div key={`${mg.groupName}-${mi}`} className="bfo-matrix-scroll">
                <table className="bfo-matrix-table bb-mono">
                  <thead>
                    <tr>
                      <th>{privacyMode ? `Stage ${mi + 1}` : mg.groupName}</th>
                      {cols.map((c, ci) => <th key={c}>{privacyMode ? `Dst ${ci + 1}` : c}</th>)}
                    </tr>
                  </thead>
                  <tbody>
                    {mg.rows.map((r, ri) => (
                      <tr key={`${r.from}-${ri}`}>
                        <td>{privacyMode ? `Src ${ri + 1}` : r.from}</td>
                        {cols.map((c) => {
                          const cell = r.ups.find((u) => u.name === c)
                          if (!cell || cell.ms === null) return <td key={c} className="is-empty">—</td>
                          const tone = cell.healthy === false || (cell.loss_pct ?? 0) >= 5 ? 'is-down' : cell.ms > 180 ? 'is-warn' : 'is-ok'
                          return (
                            <td key={c} className={tone}>
                              {cell.ms.toFixed(0)}ms
                              {(cell.loss_pct ?? 0) > 0 ? `/${cell.loss_pct?.toFixed(0)}%` : ''}
                            </td>
                          )
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          })}
        </div>
      )}

      {/* End-to-End Trend Sparkline */}
      {trendSvg && trendSvg.path && (
        <div className="bfo-fwd-sub">
          <div className="bfo-sub-label">{t('e2eTrend')} (max {trendSvg.maxMs} ms)</div>
          <svg className="bfo-fwd-trend" viewBox={`0 0 ${trendSvg.W} ${trendSvg.H}`} preserveAspectRatio="none">
            {trendSvg.lossBars.map((b, i) => (
              <rect key={i} x={b.x - 1.5} y={trendSvg.H - 4 - b.h} width="3" height={b.h} fill="rgba(244,63,94,0.55)" />
            ))}
            <path d={trendSvg.path} fill="none" stroke="#38bdf8" strokeWidth="1.8" />
          </svg>
        </div>
      )}
    </article>
  )
}

export function BackboneFleetOverview({ data, privacyMode, initialTab = 'nodes' }: BackboneFleetOverviewProps) {
  const { lang, t } = useBackboneUi()
  const formatSpeed = useNetworkSpeed()
  const servers = data.servers || []
  const forward = data.forward || []

  const [tab, setTab] = useState<FleetOverviewTab>(initialTab)
  const [query, setQuery] = useState('')
  const [regionFilter, setRegionFilter] = useState('')
  const [groupFilter, setGroupFilter] = useState('')
  // 分组按节点顺序中第一次出现的先后排列，与 monitor 官方主题的分组标签一致
  const groups = useMemo(() => {
    const counts = new Map<string, number>()
    for (const s of servers) if (s.group) counts.set(s.group, (counts.get(s.group) ?? 0) + 1)
    return [...counts].map(([name, count]) => ({ name, count }))
  }, [servers])
  const [catFilter, setCatFilter] = useState<ServerCategoryKey | 'all'>('all')
  const [sortKey, setSortKey] = useState<OverviewSort>('default')
  const [layout, setLayout] = useState<'cards' | 'table'>('cards')

  // Pre-compute enriched rows for all servers
  const enriched = useMemo(() => {
    const now = Date.now()
    return servers.map((server, index) => {
      const geo = resolveServerGeo(server)
      const category = classifyServer(server)
      const health = serverHealth(server)
      const latency = averageLatency(server)
      const memPct = resourcePercentage(server.mem_used, server.mem_total) ?? 0
      const diskPct = resourcePercentage(server.disk_used, server.disk_total) ?? 0
      const trafficUsed = server.traffic_used ?? server.traffic_used_total ?? 0
      const quotaPct = server.traffic_limit ? percentage(trafficUsed, server.traffic_limit) : 0
      const remaining = computeRemainingValue(server)
      const monthly = monthlyPrice(server)
      const monthlyCostMeta = computeMonthlyTrafficCost(server)
      const expiryDays = serverExpiryDays(server, now)
      const carrier = resolveCarrierProfile(`${server.name || ''} ${server.provider_name || ''}`, category, server.return_routes)
      return {
        index,
        server,
        geo,
        category,
        health,
        latency,
        memPct,
        diskPct,
        trafficUsed,
        quotaPct,
        remaining,
        monthly,
        monthlyCostMeta,
        expiryDays,
        carrier,
      }
    })
  }, [servers])

  // Aggregate fleet-wide KPIs
  const summary = useMemo(() => {
    const onlineCount = enriched.filter((e) => e.server.online).length
    const avgHealth = enriched.length
      ? Math.round(enriched.reduce((s, e) => s + e.health.score, 0) / enriched.length)
      : 0
    const totalUp = enriched.reduce((s, e) => s + (e.server.upload_speed || 0), 0)
    const totalDown = enriched.reduce((s, e) => s + (e.server.download_speed || 0), 0)
    const totalTraffic = enriched.reduce((s, e) => s + e.trafficUsed, 0)
    // 按后台填的币种分别累计（monitor 没有汇率，不换算成人民币）
    const totalMonthly: MoneyTotals = new Map()
    const totalRemaining: MoneyTotals = new Map()
    const due30: MoneyTotals = new Map()
    for (const e of enriched) {
      if (e.monthly) addMoney(totalMonthly, e.monthly.currency, e.monthly.value)
      if (e.remaining) addMoney(totalRemaining, e.remaining.currency, e.remaining.value)
      const price = renewalPrice(e.server)
      if (price && e.expiryDays !== null && e.expiryDays >= 0 && e.expiryDays <= 30) addMoney(due30, price.currency, price.value)
    }
    const dueSoon = upcomingExpiries(servers, Date.now(), 6).filter((x) => x.days <= 14)

    // Aggregate daily traffic across all servers by date
    const byDate = new Map<string, { uplink: number; downlink: number; total: number }>()
    for (const s of servers) {
      for (const row of s.daily_traffic || []) {
        if (!row.date) continue
        const cur = byDate.get(row.date) || { uplink: 0, downlink: 0, total: 0 }
        cur.uplink += row.uplink || 0
        cur.downlink += row.downlink || 0
        cur.total += row.total || (row.uplink || 0) + (row.downlink || 0)
        byDate.set(row.date, cur)
      }
    }
    const fleetDaily = [...byDate.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, row]) => ({ date, ...row }))

    return {
      onlineCount,
      avgHealth,
      totalUp,
      totalDown,
      totalTraffic,
      totalMonthly,
      totalRemaining,
      due30,
      dueSoon,
      fleetDaily,
    }
  }, [enriched, servers])

  const regions = useMemo(() => {
    const map = new Map<string, { country: string; label: string; count: number }>()
    for (const e of enriched) {
      const k = e.geo.country || 'XX'
      const cur = map.get(k) || { country: k, label: `${countryFlag(k)} ${k}`, count: 0 }
      cur.count++
      map.set(k, cur)
    }
    return [...map.values()].sort((a, b) => b.count - a.count)
  }, [enriched])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    const list = enriched.filter((e) => {
      if (groupFilter && e.server.group !== groupFilter) return false
      if (regionFilter && e.geo.country !== regionFilter) return false
      if (catFilter !== 'all' && e.category !== catFilter) return false
      if (q) {
        const hay = `${e.server.name || ''} ${e.server.group || ''} ${e.geo.city} ${e.geo.cityZh} ${e.geo.country} ${e.server.provider_name || ''} ${e.carrier.shortTag}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
    return [...list].sort((a, b) => {
      if (sortKey === 'health') return b.health.score - a.health.score
      if (sortKey === 'latency') return (a.latency ?? 9999) - (b.latency ?? 9999)
      if (sortKey === 'traffic') return b.trafficUsed - a.trafficUsed
      if (sortKey === 'expiry') return (a.expiryDays ?? 99999) - (b.expiryDays ?? 99999)
      if (sortKey === 'cost') return (b.monthly?.value ?? -1) - (a.monthly?.value ?? -1)
      return a.index - b.index
    })
  }, [enriched, query, groupFilter, regionFilter, catFilter, sortKey])

  const labelFor = (item: (typeof enriched)[number]) => {
    const raw = item.server.name || `Node ${item.index + 1}`
    if (!privacyMode) return raw
    return `${item.geo.code}-${String(item.index + 1).padStart(2, '0')}`
  }

  return (
    <section className="bfo-shell" aria-label={t('viewOverview')}>
      {/* Top 5 Fleet Telemetry KPI Strip */}
      <div className="bfo-kpi-grid">
        <div className="bfo-kpi">
          <div className="bfo-kpi-label"><Server size={13} /> {t('kpiOnline')}</div>
          <div className="bfo-kpi-val bb-mono">
            <strong>{summary.onlineCount}</strong>
            <span>/ {servers.length}</span>
          </div>
          <div className="bfo-kpi-sub bb-mono">
            <HeartPulse size={11} /> {t('kpiHealth')} {summary.avgHealth}/100
          </div>
        </div>

        <div className="bfo-kpi">
          <div className="bfo-kpi-label"><Activity size={13} /> {t('kpiSpeed')}</div>
          <div className="bfo-kpi-val bb-mono">
            <strong>{formatSpeed(summary.totalUp + summary.totalDown)}</strong>
          </div>
          <div className="bfo-kpi-sub bb-mono">
            ↑ {formatSpeed(summary.totalUp)} · ↓ {formatSpeed(summary.totalDown)}
          </div>
        </div>

        <div className="bfo-kpi">
          <div className="bfo-kpi-label"><BarChart3 size={13} /> {t('kpiTraffic')}</div>
          <div className="bfo-kpi-val bb-mono">
            <strong>{fmtBytes(summary.totalTraffic)}</strong>
          </div>
          <div className="bfo-kpi-sub bb-mono">
            {summary.fleetDaily.length > 0
              ? `${lang === 'en' ? 'Today' : '今日'} ${fmtBytes(summary.fleetDaily[summary.fleetDaily.length - 1]?.total)}`
              : t('noDailyTraffic')}
          </div>
        </div>

        <div className="bfo-kpi">
          <div className="bfo-kpi-label"><Wallet size={13} /> {t('kpiCost')}</div>
          {/* 多币种合计换行显示，不截断（monitor 主题） */}
          <div className={`bfo-kpi-val bb-mono is-money ${summary.totalMonthly.size > 1 ? 'is-multi' : ''}`}>
            <strong>{formatTotals(summary.totalMonthly) ? `${formatTotals(summary.totalMonthly)}/m` : '—'}</strong>
          </div>
          <div className="bfo-kpi-sub bb-mono is-money">
            {formatTotals(summary.totalRemaining) ? `${t('remainingValue')} ${formatTotals(summary.totalRemaining)}` : t('noBillingData')}
          </div>
        </div>

        <div className="bfo-kpi">
          <div className="bfo-kpi-label"><CalendarClock size={13} /> {t('kpiExpiry')}</div>
          <div className="bfo-kpi-val bb-mono">
            <strong className={summary.dueSoon.length > 0 ? 'is-warn' : 'is-ok'}>{summary.dueSoon.length}</strong>
            <span>{lang === 'en' ? ' ≤14d' : ' 台 (14天内)'}</span>
          </div>
          <div className="bfo-kpi-sub bb-mono">
            {summary.dueSoon[0]
              ? `${privacyMode ? 'Node' : summary.dueSoon[0].name.slice(0, 12)} · ${summary.dueSoon[0].days <= 0 ? t('expired') : `${summary.dueSoon[0].days}${t('daysLeft')}`}`
              : (lang === 'en' ? 'All renewals healthy' : '暂无临期节点')}
          </div>
        </div>
      </div>

      {/* Sub-view Navigation Tabs */}
      <div className="bfo-subtabs-wrap">
        <nav className="bfo-subtabs" role="tablist">
          {(
            [
              ['nodes', <LayoutGrid size={13} key="n" />, t('tabNodes'), servers.length],
              ['traffic', <BarChart3 size={13} key="t" />, t('tabTraffic'), null],
              ['billing', <Wallet size={13} key="b" />, t('tabBilling'), null],
              ['insights', <Flame size={13} key="i" />, t('tabInsights'), null],
              ['forward', <Network size={13} key="f" />, t('tabForward'), forward.length],
            ] as Array<[FleetOverviewTab, React.ReactNode, string, number | null]>
          )
            // monitor 没有转发链：没有数据时不显示「转发链监控」
            .filter(([key]) => key !== 'forward' || forward.length > 0)
            .map(([key, icon, label, badge]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              className={`bfo-subtab ${tab === key ? 'is-active' : ''}`}
              onClick={() => setTab(key)}
            >
              {icon}
              <span>{label}</span>
              {badge !== null && badge > 0 && <em className="bb-mono">{badge}</em>}
            </button>
          ))}
        </nav>
      </div>

      {/* TAB 1: NODES CARDS & TABLE */}
      {tab === 'nodes' && (
        <div className="bfo-section">
          <div className="bfo-toolbar">
            <label className="bfo-search">
              <Search size={14} />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('searchPlaceholder')}
              />
            </label>
            {/* monitor 面板里给节点设的分组；站长没设分组时不显示 */}
            {groups.length > 0 && (
              <select value={groupFilter} onChange={(e) => setGroupFilter(e.target.value)} aria-label={lang === 'en' ? 'All groups' : '全部分组'}>
                <option value="">{lang === 'en' ? 'All groups' : '全部分组'}</option>
                {groups.map((g) => (
                  <option key={g.name} value={g.name}>{g.name} ({g.count})</option>
                ))}
              </select>
            )}
            <select value={regionFilter} onChange={(e) => setRegionFilter(e.target.value)} aria-label={t('allRegions')}>
              <option value="">{t('allRegions')}</option>
              {regions.map((r) => (
                <option key={r.country} value={r.country}>{r.label} ({r.count})</option>
              ))}
            </select>
            <select value={catFilter} onChange={(e) => setCatFilter(e.target.value as ServerCategoryKey | 'all')} aria-label={t('allCategories')}>
              <option value="all">{t('allCategories')}</option>
              <option value="relay">{lang === 'en' ? 'Optimized Relay' : '优化中转'}</option>
              <option value="residential">{lang === 'en' ? 'Residential ISP' : '原生家宽'}</option>
              <option value="landing">{lang === 'en' ? 'Landing' : '高速落地'}</option>
              <option value="infra">{lang === 'en' ? 'Infrastructure' : '核心基建'}</option>
            </select>
            <select value={sortKey} onChange={(e) => setSortKey(e.target.value as OverviewSort)}>
              <option value="default">{t('sortDefault')}</option>
              <option value="health">{t('sortHealth')}</option>
              <option value="latency">{t('sortLatency')}</option>
              <option value="traffic">{t('sortTraffic')}</option>
              <option value="expiry">{t('sortExpiry')}</option>
              <option value="cost">{t('sortCost')}</option>
            </select>
            <div className="bfo-seg-pills">
              <button type="button" className={layout === 'cards' ? 'is-active' : ''} onClick={() => setLayout('cards')}>
                <LayoutGrid size={12} /> {t('viewCards')}
              </button>
              <button type="button" className={layout === 'table' ? 'is-active' : ''} onClick={() => setLayout('table')}>
                <List size={12} /> {t('viewTable')}
              </button>
            </div>
          </div>

          {layout === 'cards' ? (
            <div className="bfo-cards-grid">
              {filtered.map((item) => {
                const { server, geo, health, latency, memPct, diskPct, quotaPct, remaining, expiryDays } = item
                return (
                  <article
                    key={item.index}
                    className={`bfo-node-card ${server.online ? '' : 'is-offline'}`}
                    onClick={() => openServerDetail(item.index)}
                  >
                    <header className="bfo-nc-head">
                      <div className="bfo-nc-title">
                        <span className="bfo-flag">{countryFlag(geo.country)}</span>
                        {!privacyMode && <ProviderLogo path={server.provider_logo} name={server.provider_name} url={server.provider_url} size={16} />}
                        <strong title={labelFor(item)}>{labelFor(item)}</strong>
                      </div>
                      <span className={`bfo-health-badge bb-mono is-${health.tone}`}>
                        {server.online ? `${health.score}` : 'OFF'}
                      </span>
                    </header>

                    <div className="bfo-nc-meters bb-mono">
                      <div className="bfo-meter">
                        <span><Cpu size={10} /> CPU</span>
                        <i><b style={{ width: `${Math.min(100, server.cpu_pct ?? 0)}%`, background: '#38bdf8' }} /></i>
                        <em>{Math.round(server.cpu_pct ?? 0)}%</em>
                      </div>
                      <div className="bfo-meter">
                        <span><MemoryStick size={10} /> RAM</span>
                        <i><b style={{ width: `${Math.min(100, memPct)}%`, background: '#a78bfa' }} /></i>
                        <em>{Math.round(memPct)}%</em>
                      </div>
                      <div className="bfo-meter">
                        <span><HardDrive size={10} /> DSK</span>
                        <i><b style={{ width: `${Math.min(100, diskPct)}%`, background: '#34d399' }} /></i>
                        <em>{Math.round(diskPct)}%</em>
                      </div>
                    </div>

                    <div className="bfo-nc-net bb-mono">
                      <span><ArrowUp size={10} /> {formatSpeed(server.upload_speed ?? 0)}</span>
                      <span><ArrowDown size={10} /> {formatSpeed(server.download_speed ?? 0)}</span>
                      {latency !== undefined && <span className="is-ping">{latency} ms</span>}
                      <MiniConnSparkline tcp={server.conn_history?.tcp} udp={server.conn_history?.udp} />
                    </div>

                    <footer className="bfo-nc-foot bb-mono">
                      <span>
                        {fmtBytes(item.trafficUsed, trafficBase(server))}
                        {server.traffic_limit ? ` / ${fmtBytes(server.traffic_limit, trafficBase(server))} (${Math.round(quotaPct)}%)` : ''}
                      </span>
                      <span className="bfo-nc-billing">
                        {isPermanent(server)
                          ? t('permanent')
                          : expiryDays !== null
                            ? (expiryDays < 0 ? t('expired') : expiryDays === 0 ? t('todayDue') : `${expiryDays}${t('daysLeft')}`)
                            : fmtUptime(server.uptime, lang === 'en')}
                        {remaining && ` · ${formatMoney(remaining.value, remaining.currency, remaining.isCny)}`}
                      </span>
                    </footer>
                  </article>
                )
              })}
            </div>
          ) : (
            <div className="bfo-table-scroll">
              <table className="bfo-table bb-mono">
                <thead>
                  <tr>
                    <th>Node</th>
                    <th>Score</th>
                    <th>CPU / RAM / Disk</th>
                    <th>Throughput</th>
                    <th>Latency</th>
                    <th>Traffic</th>
                    <th>Expiry / Residual</th>
                  </tr>
                </thead>
                <tbody>
                  {filtered.map((item) => (
                    <tr key={item.index} onClick={() => openServerDetail(item.index)}>
                      <td className="bfo-td-name">
                        <span>{countryFlag(item.geo.country)}</span>
                        {!privacyMode && <ProviderLogo path={item.server.provider_logo} name={item.server.provider_name} url={item.server.provider_url} size={15} />}
                        <strong>{labelFor(item)}</strong>
                      </td>
                      <td>
                        <span className={`bfo-health-badge is-${item.health.tone}`}>
                          {item.server.online ? item.health.score : 'OFF'}
                        </span>
                      </td>
                      <td>{Math.round(item.server.cpu_pct ?? 0)}% / {Math.round(item.memPct)}% / {Math.round(item.diskPct)}%</td>
                      <td>↑ {formatSpeed(item.server.upload_speed ?? 0)} · ↓ {formatSpeed(item.server.download_speed ?? 0)}</td>
                      <td>{item.latency !== undefined ? `${item.latency} ms` : '—'}</td>
                      <td>
                        {fmtBytes(item.trafficUsed, trafficBase(item.server))}
                        {item.server.traffic_limit ? ` (${Math.round(item.quotaPct)}%)` : ''}
                      </td>
                      <td>
                        {isPermanent(item.server)
                          ? t('permanent')
                          : item.expiryDays !== null
                            ? `${item.expiryDays}${t('daysLeft')}`
                            : '—'}
                        {item.remaining ? ` · ${formatMoney(item.remaining.value, item.remaining.currency, item.remaining.isCny)}` : ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: DAILY TRAFFIC & QUOTA RANKING */}
      {tab === 'traffic' && (
        <div className="bfo-section">
          <div className="bfo-panel">
            <h3 className="bfo-panel-title"><BarChart3 size={14} /> {t('dailyTrafficTitle')}</h3>
            <FleetDailyTraffic fallback={summary.fleetDaily} />
          </div>

          <div className="bfo-two-col">
            <div className="bfo-panel">
              <h3 className="bfo-panel-title"><Activity size={14} /> {t('quotaRankingTitle')}</h3>
              <div className="bfo-rank-list bb-mono">
                {[...enriched]
                  .filter((e) => e.server.traffic_limit && e.server.traffic_limit > 0)
                  .sort((a, b) => b.quotaPct - a.quotaPct)
                  .slice(0, 12)
                  .map((e) => (
                    <button key={e.index} type="button" className="bfo-rank-row" onClick={() => openServerDetail(e.index)}>
                      <span className="bfo-rr-name">{countryFlag(e.geo.country)} {labelFor(e)}</span>
                      <span className="bfo-rr-bar">
                        <i style={{ width: `${Math.min(100, e.quotaPct)}%`, background: e.quotaPct >= 90 ? '#f43f5e' : e.quotaPct >= 75 ? '#f59e0b' : '#38bdf8' }} />
                      </span>
                      <span className="bfo-rr-val">{e.quotaPct.toFixed(1)}% ({fmtBytes(e.trafficUsed, trafficBase(e.server))})</span>
                    </button>
                  ))}
              </div>
            </div>

            <div className="bfo-panel">
              <h3 className="bfo-panel-title"><Sparkles size={14} /> {t('speedRankingTitle')}</h3>
              <div className="bfo-rank-list bb-mono">
                {[...enriched]
                  .sort((a, b) => ((b.server.upload_speed || 0) + (b.server.download_speed || 0)) - ((a.server.upload_speed || 0) + (a.server.download_speed || 0)))
                  .slice(0, 12)
                  .map((e) => {
                    const tot = (e.server.upload_speed || 0) + (e.server.download_speed || 0)
                    return (
                      <button key={e.index} type="button" className="bfo-rank-row" onClick={() => openServerDetail(e.index)}>
                        <span className="bfo-rr-name">{countryFlag(e.geo.country)} {labelFor(e)}</span>
                        <span className="bfo-rr-val">↑ {formatSpeed(e.server.upload_speed || 0)} · ↓ {formatSpeed(e.server.download_speed || 0)} ({formatSpeed(tot)})</span>
                      </button>
                    )
                  })}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: BILLING, RENEWAL TIMELINE & RESIDUAL VALUE */}
      {tab === 'billing' && (
        <div className="bfo-section">
          <div className="bfo-billing-kpis bb-mono">
            <div className="bfo-bk"><span>{t('billingMonthly')}</span><strong>{formatTotals(summary.totalMonthly, 1) ?? '—'}</strong></div>
            <div className="bfo-bk"><span>{t('billingYearly')}</span><strong>{formatTotals(scaleMoney(summary.totalMonthly, 12)) ?? '—'}</strong></div>
            <div className="bfo-bk"><span>{t('billingRemaining')}</span><strong>{formatTotals(summary.totalRemaining) ?? '—'}</strong></div>
            <div className="bfo-bk"><span>{t('billingDue30d')}</span><strong className={summary.due30.size > 0 ? 'is-warn' : ''}>{formatTotals(summary.due30) ?? '—'}</strong></div>
          </div>

          <div className="bfo-panel">
            <h3 className="bfo-panel-title"><CalendarClock size={14} /> {t('expiryTimeline')}</h3>
            <div className="bfo-timeline-strip">
              {[...enriched]
                .filter((e) => e.expiryDays !== null)
                .sort((a, b) => (a.expiryDays ?? 99999) - (b.expiryDays ?? 99999))
                .map((e) => {
                  const tone = e.expiryDays! < 0 ? 'is-down' : e.expiryDays! <= 14 ? 'is-warn' : 'is-ok'
                  return (
                    <div key={e.index} className={`bfo-tl-card ${tone}`} onClick={() => openServerDetail(e.index)}>
                      <div className="bfo-tl-head">
                        <span>{countryFlag(e.geo.country)}</span>
                        {!privacyMode && <ProviderLogo path={e.server.provider_logo} name={e.server.provider_name} url={e.server.provider_url} size={15} />}
                        <strong>{labelFor(e)}</strong>
                      </div>
                      <div className="bfo-tl-days bb-mono">
                        {e.expiryDays! < 0 ? t('expired') : e.expiryDays === 0 ? t('todayDue') : `${e.expiryDays} ${t('daysLeft')}`}
                      </div>
                      <div className="bfo-tl-meta bb-mono">
                        <span>{e.server.expires_at?.slice(0, 10)}</span>
                        {e.remaining && <span>{formatMoney(e.remaining.value, e.remaining.currency, e.remaining.isCny)}</span>}
                      </div>
                      {!privacyMode && e.server.provider_url && (
                        <a
                          className="bfo-tl-renew"
                          href={e.server.provider_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          onClick={(ev) => ev.stopPropagation()}
                        >
                          {t('renewLink')} <ExternalLink size={10} />
                        </a>
                      )}
                    </div>
                  )
                })}
              {enriched.every((e) => e.expiryDays === null) && <div className="bfo-empty">{t('noBillingData')}</div>}
            </div>
          </div>

          <div className="bfo-panel">
            <h3 className="bfo-panel-title"><Wallet size={14} /> {t('costTable')}</h3>
            <div className="bfo-table-scroll">
              <table className="bfo-table bb-mono">
                <thead>
                  <tr>
                    <th>Node</th>
                    <th>Price / Cycle</th>
                    <th>{t('monthlyCost')}</th>
                    <th>{t('pricePerTb')}</th>
                    <th>Expiry</th>
                    <th>{t('remainingValue')}</th>
                  </tr>
                </thead>
                <tbody>
                  {[...enriched]
                    .filter((e) => e.server.renewal_price !== undefined || e.expiryDays !== null)
                    .sort((a, b) => (b.monthly?.value ?? -1) - (a.monthly?.value ?? -1))
                    .map((e) => (
                      <tr key={e.index} onClick={() => openServerDetail(e.index)}>
                        <td className="bfo-td-name">
                          <span>{countryFlag(e.geo.country)}</span>
                          {!privacyMode && <ProviderLogo path={e.server.provider_logo} name={e.server.provider_name} url={e.server.provider_url} size={15} />}
                          <strong>{labelFor(e)}</strong>
                        </td>
                        <td>
                          {e.server.renewal_price !== undefined
                            ? `${formatMoney(e.server.renewal_price, e.server.renewal_currency || 'CNY', (e.server.renewal_currency || 'CNY').toUpperCase() === 'CNY', true)} / ${CYCLE_LABELS[e.server.renewal_cycle || 'month'] || ''}`
                            : '—'}
                        </td>
                        <td>{e.monthly ? `${money(e.monthly.value, e.monthly.currency, 1)}/m` : '—'}</td>
                        <td>
                          {e.monthlyCostMeta
                            ? `${formatMoney(e.monthlyCostMeta.perTB, e.monthlyCostMeta.currency, e.monthlyCostMeta.isCny, true)}/TB`
                            : '—'}
                        </td>
                        <td>
                          {isPermanent(e.server)
                            ? t('permanent')
                            : e.expiryDays !== null
                              ? `${e.server.expires_at?.slice(0, 10)} (${e.expiryDays}d)`
                              : '—'}
                        </td>
                        <td>
                          {e.remaining
                            ? formatMoney(e.remaining.value, e.remaining.currency, e.remaining.isCny, true)
                            : '—'}
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: MULTI-DIMENSION LEADERBOARDS & RESOURCE PRESSURE HEATMAP */}
      {tab === 'insights' && (
        <div className="bfo-section">
          <div className="bfo-panel">
            <h3 className="bfo-panel-title"><Flame size={14} /> {t('heatmapTitle')}</h3>
            <div className="bfo-heatmap-grid bb-mono">
              {enriched.map((e) => {
                const cellTone = (v: number) => (v >= 85 ? 'is-hot' : v >= 65 ? 'is-warm' : 'is-cool')
                return (
                  <button key={e.index} type="button" className="bfo-hm-card" onClick={() => openServerDetail(e.index)}>
                    <div className="bfo-hm-head">
                      <span>{countryFlag(e.geo.country)} {labelFor(e)}</span>
                      <em className={`is-${e.health.tone}`}>{e.health.score}</em>
                    </div>
                    <div className="bfo-hm-cells">
                      <span className={cellTone(e.server.cpu_pct ?? 0)}>C {Math.round(e.server.cpu_pct ?? 0)}%</span>
                      <span className={cellTone(e.memPct)}>M {Math.round(e.memPct)}%</span>
                      <span className={cellTone(e.diskPct)}>D {Math.round(e.diskPct)}%</span>
                      <span className={cellTone(e.quotaPct)}>Q {Math.round(e.quotaPct)}%</span>
                    </div>
                  </button>
                )
              })}
            </div>
          </div>

          <div className="bfo-two-col">
            <div className="bfo-panel">
              <h3 className="bfo-panel-title"><HeartPulse size={14} /> {t('boardHealth')}</h3>
              <div className="bfo-rank-list bb-mono">
                {[...enriched].sort((a, b) => b.health.score - a.health.score).slice(0, 8).map((e) => (
                  <button key={e.index} type="button" className="bfo-rank-row" onClick={() => openServerDetail(e.index)}>
                    <span className="bfo-rr-name">{countryFlag(e.geo.country)} {labelFor(e)}</span>
                    <span className={`bfo-health-badge is-${e.health.tone}`}>{e.health.score} · {e.health.label}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="bfo-panel">
              <h3 className="bfo-panel-title"><AlertTriangle size={14} /> {t('boardLoad')}</h3>
              <div className="bfo-rank-list bb-mono">
                {[...enriched]
                  .sort((a, b) => Math.max(b.server.cpu_pct ?? 0, b.memPct, b.diskPct) - Math.max(a.server.cpu_pct ?? 0, a.memPct, a.diskPct))
                  .slice(0, 8)
                  .map((e) => (
                    <button key={e.index} type="button" className="bfo-rank-row" onClick={() => openServerDetail(e.index)}>
                      <span className="bfo-rr-name">{countryFlag(e.geo.country)} {labelFor(e)}</span>
                      <span className="bfo-rr-val">CPU {Math.round(e.server.cpu_pct ?? 0)}% · RAM {Math.round(e.memPct)}%</span>
                    </button>
                  ))}
              </div>
            </div>

            <div className="bfo-panel">
              <h3 className="bfo-panel-title"><Activity size={14} /> {t('boardLatency')}</h3>
              <div className="bfo-rank-list bb-mono">
                {[...enriched]
                  .filter((e) => e.latency !== undefined && e.server.online)
                  .sort((a, b) => (a.latency ?? 9999) - (b.latency ?? 9999))
                  .slice(0, 8)
                  .map((e) => (
                    <button key={e.index} type="button" className="bfo-rank-row" onClick={() => openServerDetail(e.index)}>
                      <span className="bfo-rr-name">{countryFlag(e.geo.country)} {labelFor(e)}</span>
                      <span className="bfo-rr-val is-ok">{e.latency} ms</span>
                    </button>
                  ))}
              </div>
            </div>

            <div className="bfo-panel">
              <h3 className="bfo-panel-title"><Server size={14} /> {t('boardUptime')}</h3>
              <div className="bfo-rank-list bb-mono">
                {[...enriched]
                  .filter((e) => (e.server.uptime ?? 0) > 0)
                  .sort((a, b) => (b.server.uptime ?? 0) - (a.server.uptime ?? 0))
                  .slice(0, 8)
                  .map((e) => (
                    <button key={e.index} type="button" className="bfo-rank-row" onClick={() => openServerDetail(e.index)}>
                      <span className="bfo-rr-name">{countryFlag(e.geo.country)} {labelFor(e)}</span>
                      <span className="bfo-rr-val">{fmtUptime(e.server.uptime, lang === 'en')}</span>
                    </button>
                  ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: FORWARD CHAINS SLA, BRANCH ROUTES & PAIRWISE LATENCY MATRIX */}
      {tab === 'forward' && (
        <div className="bfo-section">
          {forward.length === 0 ? (
            <div className="bfo-panel">
              <div className="bfo-empty">{t('forwardEmpty')}</div>
            </div>
          ) : (
            <div className="bfo-fwd-grid">
              {forward.map((chain, idx) => (
                <ForwardChainMonitorCard key={`${chain.name}-${idx}`} chain={chain} idx={idx} privacyMode={privacyMode} />
              ))}
            </div>
          )}
        </div>
      )}
    </section>
  )
}
