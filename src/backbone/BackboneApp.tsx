import { Suspense, lazy, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeftRight,
  ChevronDown,
  ChevronUp,
  Compass,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  LayoutDashboard,
  LayoutGrid,
  Map as MapIcon,
  Minus,
  Moon,
  Network,
  PanelRight,
  Plus,
  Radio,
  RotateCcw,
  Scissors,
  Search,
  ShieldAlert,
  Sparkles,
  Sun,
  X,
} from 'lucide-react'
import type { ProbePayload, ThemeName } from '../types'
import { ProviderLogo } from '../ProviderLogo'
import { applyAppearance, useRuntimeAdminUrl } from '../use-probe'
import { openServerDetail } from '../server-detail-route'
import type { BackboneFocusTarget, BackboneProjectionMode } from './BackboneMap'
import type { FleetOverviewTab } from './BackboneFleetOverview'

const BackboneMap = lazy(() => import('./BackboneMap').then((m) => ({ default: m.BackboneMap })))
const BackboneGlobe3D = lazy(() => import('./BackboneGlobe3D').then((m) => ({ default: m.BackboneGlobe3D })))
const BackboneOrbitRadar = lazy(() => import('./BackboneOrbitRadar').then((m) => ({ default: m.BackboneOrbitRadar })))
const BackboneTopology = lazy(() => import('./BackboneTopology').then((m) => ({ default: m.BackboneTopology })))
const BackboneFleetOverview = lazy(() =>
  import('./BackboneFleetOverview').then((m) => ({ default: m.BackboneFleetOverview })),
)
import { BACKBONE_2D_ZOOM_MAX, BACKBONE_3D_ZOOM_MAX, BACKBONE_ZOOM_MAX, BACKBONE_ZOOM_MIN } from './zoom-math'
import {
  BACKBONE_COLOR_KEY,
  BACKBONE_LANG_KEY,
  BackboneUiContext,
  makeTranslator,
  readBackboneColorMode,
  readBackboneLang,
  type BackboneColorMode,
  type BackboneLang,
} from './backbone-i18n'
import {
  buildBackboneGraph,
  computeActiveRoute,
  formatSpeedCompact,
  type ActiveRouteTelemetry,
  type BackboneHub,
  type BackboneStation,
} from './backbone-model'
import { classifyMacroRegion } from './subsea-atlas'
import { countryFlag, resolveStationCarrier } from './carrier-tier'
import {
  CalibratedPingSparkline,
  displayChainLabel,
  displayStationFullName,
  displayStationName,
  matchesPowerQuery,
  summarizeRollingPing,
  UnlockMicroBadges,
} from './telemetry-widgets'
import '../mini/mini.css'
import './backbone.css'

type BackboneViewMode = BackboneProjectionMode | 'topology' | 'radar' | 'overview'
type FleetCategoryFilter = 'all' | 'relay' | 'residential' | 'landing' | 'offline'
type FleetSortKey = 'default' | 'ping' | 'flow' | 'cpu'

const PROJECTION_PREF_KEY = 'jiwo-backbone-projection'

function readProjectionPref(): BackboneViewMode {
  try {
    const q = new URLSearchParams(window.location.search).get('view')
    if (q === '3d' || q === '2d' || q === 'topology' || q === 'radar' || q === 'overview') return q
    const v = localStorage.getItem(PROJECTION_PREF_KEY)
    if (v === '3d' || v === '2d' || v === 'topology' || v === 'radar' || v === 'overview') return v
    if (typeof window !== 'undefined' && window.innerWidth < 760) return 'overview'
    return '3d'
  } catch {
    return '3d'
  }
}

/** Smoothly ease telemetry numbers when rerouting or switching routes. */
function useAnimatedNumber(target: number, durationMs = 420): number {
  const [display, setDisplay] = useState(target)
  const fromRef = useRef(target)
  const latestRef = useRef(target)
  latestRef.current = display

  useEffect(() => {
    const startVal = latestRef.current
    if (startVal === 0 || Math.abs(target - startVal) < 0.05) {
      setDisplay(target)
      return
    }
    fromRef.current = startVal
    const startTime = performance.now()
    let raf = 0
    const tick = (now: number) => {
      const p = Math.min(1, (now - startTime) / durationMs)
      const ease = 1 - Math.pow(1 - p, 3)
      setDisplay(fromRef.current + (target - fromRef.current) * ease)
      if (p < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [target, durationMs])

  return display
}

function formatClockUtc8(): string {
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: 'Asia/Shanghai',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(new Date())
  } catch {
    return ''
  }
}

export default function BackboneApp({
  data,
  error,
  updatedAt,
  fromSnapshot,
  onThemeChange,
}: {
  data: ProbePayload
  error?: string
  updatedAt?: number
  fromSnapshot?: boolean
  onThemeChange?: (name: ThemeName | null) => void
}) {
  void onThemeChange
  const graph = useMemo(() => buildBackboneGraph(data), [data])
  const searchInputRef = useRef<HTMLInputElement>(null)

  const [rawMode, setMode] = useState<BackboneViewMode>(readProjectionPref)
  // 链路星图按转发链（入口 → 中转 → 落地）构建；monitor 没有转发链数据，那里画出的线路
  // 和延迟都是推测，没有数据时不提供这个视图（记住的选择或 ?view=topology 都回到 3D）。
  const topologyAvailable = (data.forward?.length ?? 0) > 0
  const mode: BackboneViewMode = rawMode === 'topology' && !topologyAvailable ? '3d' : rawMode
  const [overviewTab, setOverviewTab] = useState<FleetOverviewTab>('nodes')
  const [lang, setLangState] = useState<BackboneLang>(readBackboneLang)
  const [colorMode, setColorModeState] = useState<BackboneColorMode>(readBackboneColorMode)
  const adminUrl = useRuntimeAdminUrl()

  const setLang = (next: BackboneLang) => {
    setLangState(next)
    try { localStorage.setItem(BACKBONE_LANG_KEY, next) } catch { /* ignore */ }
    window.dispatchEvent(new Event('backbone-ui-change'))
  }

  const setColorMode = (next: BackboneColorMode) => {
    setColorModeState(next)
    try { localStorage.setItem(BACKBONE_COLOR_KEY, next) } catch { /* ignore */ }
    applyAppearance()
    window.dispatchEvent(new Event('backbone-ui-change'))
  }

  const t = useMemo(() => makeTranslator(lang), [lang])
  const uiCtx = useMemo(
    () => ({ lang, setLang, colorMode, setColorMode, t }),
    [lang, colorMode, t],
  )

  useEffect(() => {
    applyAppearance()
  }, [colorMode])
  const [zoom, setZoom] = useState(() => {
    try {
      const f = new URLSearchParams(window.location.search).get('focus')
      return f ? 1.65 : 1.18
    } catch {
      return 1.18
    }
  })
  const [resetSignal, setResetSignal] = useState(0)
  const [focusTarget, setFocusTarget] = useState<BackboneFocusTarget | null>(() => {
    try {
      const f = new URLSearchParams(window.location.search).get('focus')?.toUpperCase()
      if (f && graph.hubMap.has(f)) {
        const h = graph.hubMap.get(f)!
        return { coords: [...h.coords], zoom: 1.65, seq: 1 }
      }
      return null
    } catch {
      return null
    }
  })
  const [showAllFlow, setShowAllFlow] = useState(true)
  const [autoOrbit, setAutoOrbit] = useState(false)
  const [horizonTilt, setHorizonTilt] = useState(false)
  const [webglFallback, setWebglFallback] = useState(false)
  const [privacyMode, setPrivacyMode] = useState(() => {
    try {
      return new URLSearchParams(window.location.search).get('privacy') === '1'
    } catch {
      return false
    }
  })
  const [fleetOpen, setFleetOpen] = useState(() => {
    if (typeof window === 'undefined') return true
    return window.innerWidth >= 1120
  })

  const [fromId, setFromId] = useState<string | null>(() => graph.presets[0]?.fromId ?? graph.stations[0]?.id ?? null)
  const [toId, setToId] = useState<string | null>(() => graph.presets[0]?.toId ?? graph.stations[graph.stations.length - 1]?.id ?? null)
  const [cutIds, setCutIds] = useState<Set<string>>(() => new Set())
  const [hoveredFiberId, setHoveredFiberId] = useState<string | null>(null)
  const [hoveredStationId, setHoveredStationId] = useState<string | null>(null)
  const [selectedStationId, setSelectedStationId] = useState<string | null>(null)
  const [selectedHubCode, setSelectedHubCode] = useState<string | null>(() => {
    try {
      const f = new URLSearchParams(window.location.search).get('focus')?.toUpperCase()
      return f && graph.hubMap.has(f) ? f : null
    } catch {
      return null
    }
  })

  const [routePickerOpen, setRoutePickerOpen] = useState(false)
  const [tracerouteOpen, setTracerouteOpen] = useState(true)
  const [scenariosOpen, setScenariosOpen] = useState(false)
  const [fleetQuery, setFleetQuery] = useState('')
  const [fleetFilter, setFleetFilter] = useState<FleetCategoryFilter>('all')
  const [fleetSort, setFleetSort] = useState<FleetSortKey>('default')
  const [clockText, setClockText] = useState(formatClockUtc8)

  // Live 1-second UTC+8 clock for Mission Ops bar
  useEffect(() => {
    const id = window.setInterval(() => setClockText(formatClockUtc8()), 1000)
    return () => window.clearInterval(id)
  }, [])

  // Keyboard shortcuts: Cmd+K / Ctrl+K / '/' opens & focuses Fleet Power Search; Escape closes popovers
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName
      const inInput = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        if (mode === 'overview') {
          const inp = document.querySelector<HTMLInputElement>('.bfo-search input')
          inp?.focus()
          return
        }
        if (mode === 'topology') setMode('3d')
        setFleetOpen(true)
        requestAnimationFrame(() => searchInputRef.current?.focus())
        return
      }
      if (!inInput && e.key === '/') {
        e.preventDefault()
        if (mode === 'overview') {
          const inp = document.querySelector<HTMLInputElement>('.bfo-search input')
          inp?.focus()
          return
        }
        if (mode === 'topology') setMode('3d')
        setFleetOpen(true)
        requestAnimationFrame(() => searchInputRef.current?.focus())
        return
      }
      if (e.key === 'Escape') {
        setRoutePickerOpen(false)
        setScenariosOpen(false)
        setSelectedHubCode(null)
        setSelectedStationId(null)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [mode])

  // Dynamically select up to 4 quick-jump hubs prioritizing continental diversity + node count
  const quickJumpHubs = useMemo(() => {
    const realHubs = graph.hubs
      .filter((h) => h.stations.some((s) => !s.virtual))
      .sort((a, b) => b.realCount - a.realCount || b.onlineCount - a.onlineCount || a.code.localeCompare(b.code))
    const picked: BackboneHub[] = []
    const seenRegions = new Set<string>()
    for (const h of realHubs) {
      const reg = classifyMacroRegion(h.coords)
      if (!seenRegions.has(reg)) {
        seenRegions.add(reg)
        picked.push(h)
        if (picked.length >= 4) return picked
      }
    }
    for (const h of realHubs) {
      if (picked.some((p) => p.code === h.code)) continue
      picked.push(h)
      if (picked.length >= 4) break
    }
    return picked
  }, [graph.hubs])

  useEffect(() => {
    const validFrom = fromId && graph.stationMap.has(fromId)
    const validTo = toId && graph.stationMap.has(toId)
    if (validFrom && validTo) return
    const first = graph.presets[0]
    if (first) {
      setFromId(first.fromId)
      setToId(first.toId)
    } else if (graph.stations.length >= 2) {
      setFromId(graph.stations[0].id)
      setToId(graph.stations[graph.stations.length - 1].id)
    }
  }, [graph, fromId, toId])

  const handleModeChange = (next: BackboneViewMode) => {
    setMode(next)
    if (next !== 'topology') {
      setZoom(next === '3d' ? 1.18 : 1.25)
      setResetSignal((n) => n + 1)
    }
    setSelectedHubCode(null)
    setSelectedStationId(null)
    try {
      localStorage.setItem(PROJECTION_PREF_KEY, next)
    } catch {
      /* ignore */
    }
  }

  const route = useMemo(
    () => computeActiveRoute(graph, fromId, toId, cutIds),
    [graph, fromId, toId, cutIds],
  )
  const animPrimaryMs = useAnimatedNumber(route.primaryMs)
  const animRttMs = useAnimatedNumber(route.rttMs)
  const animDistanceKm = useAnimatedNumber(route.distanceKm)

  const toggleCut = (id: string) => {
    setCutIds((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const toggleScenario = (scenarioCutIds: string[]) => {
    setCutIds((prev) => {
      const next = new Set(prev)
      const allActive = scenarioCutIds.every((id) => next.has(id))
      if (allActive) {
        scenarioCutIds.forEach((id) => next.delete(id))
      } else {
        scenarioCutIds.forEach((id) => next.add(id))
      }
      return next
    })
  }

  const restoreAll = () => setCutIds(new Set())

  const activeScenarioCount = useMemo(
    () => graph.scenarios.filter((s) => s.cutIds.length > 0 && s.cutIds.every((id) => cutIds.has(id))).length,
    [graph.scenarios, cutIds],
  )

  const avgCpuPct = useMemo(() => {
    const vals = graph.stations.filter((s) => !s.virtual && s.online && s.cpuPct !== undefined).map((s) => s.cpuPct!)
    if (vals.length === 0) return 0
    return Math.round(vals.reduce((a, b) => a + b, 0) / vals.length)
  }, [graph.stations])

  const offlineCount = useMemo(
    () => graph.stations.filter((s) => !s.virtual && (!s.online || cutIds.has(s.id))).length,
    [graph.stations, cutIds],
  )

  const filteredFleet = useMemo(() => {
    const list = graph.stations
      .filter((s) => !s.virtual)
      .filter((s) => {
        const down = !s.online || cutIds.has(s.id)
        if (fleetFilter === 'offline') return down
        if (fleetFilter === 'relay') return s.category === 'relay'
        if (fleetFilter === 'residential') return s.category === 'residential'
        if (fleetFilter === 'landing') return s.category === 'landing' || s.category === 'infra'
        return true
      })
      .filter((s) => matchesPowerQuery(s, fleetQuery, cutIds.has(s.id)))

    if (fleetSort === 'ping') {
      return [...list].sort((a, b) => (a.pingMs ?? 9999) - (b.pingMs ?? 9999))
    }
    if (fleetSort === 'flow') {
      return [...list].sort((a, b) => (b.uploadSpeed + b.downloadSpeed) - (a.uploadSpeed + a.downloadSpeed))
    }
    if (fleetSort === 'cpu') {
      return [...list].sort((a, b) => (b.cpuPct ?? -1) - (a.cpuPct ?? -1))
    }
    // Default: Relays first, then Residential, then Landing/Infra, offline clearly visible
    const order: Record<BackboneStation['category'], number> = { relay: 0, residential: 1, landing: 2, infra: 3 }
    return [...list].sort((a, b) => order[a.category] - order[b.category] || a.code.localeCompare(b.code))
  }, [graph.stations, fleetFilter, fleetQuery, fleetSort, cutIds])

  const liveFeedItems = useMemo(() => {
    const items: Array<{ id: string; text: string; tone: 'down' | 'warn' | 'ok' }> = []
    for (const s of graph.stations) {
      if (!s.virtual && !s.online) {
        items.push({ id: `off:${s.id}`, text: `${displayStationName(s, privacyMode)} 离线`, tone: 'down' })
      }
    }
    if (cutIds.size > 0) {
      items.push({ id: 'cut', text: `沙盘已模拟中断 ${cutIds.size} 项 · 路由${route.reachable ? '自动绕行中' : '全部阻断'}`, tone: 'warn' })
    }
    if (route.from && route.to && route.reachable) {
      items.push({
        id: 'route',
        text: `当前追踪 ${route.from.code} → ${route.to.code} · ${route.rttMs.toFixed(1)} ms RTT (${route.hops.length} 跳)`,
        tone: 'ok',
      })
    }
    const topFlow = [...graph.stations]
      .filter((s) => !s.virtual && s.online)
      .sort((a, b) => (b.uploadSpeed + b.downloadSpeed) - (a.uploadSpeed + a.downloadSpeed))[0]
    if (topFlow) {
      items.push({
        id: 'top',
        text: `峰值流量 ${displayStationName(topFlow, privacyMode)} · ${formatSpeedCompact(topFlow.uploadSpeed + topFlow.downloadSpeed)}`,
        tone: 'ok',
      })
    }
    return items
  }, [graph.stations, cutIds, route, privacyMode])

  const selectedStation = selectedStationId ? graph.stationMap.get(selectedStationId) ?? null : null
  const selectedHub = selectedHubCode ? graph.hubMap.get(selectedHubCode) ?? null : null
  const title = privacyMode ? 'OPTICAL-OPS' : (data.title?.trim() || 'Backbone Atlas')
  const isMapStage = mode === '3d' || mode === '2d'

  return (
    <BackboneUiContext.Provider value={uiCtx}>
    <div className={`bb-root bb-mission-layout ${mode === 'topology' ? 'is-topology' : ''} ${mode === 'overview' ? 'is-overview' : ''} ${colorMode === 'light' ? 'bb-light' : ''}`}>
      {/* ============================================================
          COMMANDER MISSION OPS TOP HEADER BAR (48px Unified Single Row)
          ============================================================ */}
      <header className="bb-ops-bar">
        <div className="bb-ops-left">
          <div className="bb-ops-brand">
            {!privacyMode && data.logo ? (
              <img className="bb-ops-logo" src={data.logo} alt="" />
            ) : (
              <span className={`bb-ops-beacon ${cutIds.size > 0 ? 'is-sandbox' : ''}`} />
            )}
            <h1 className="bb-ops-title">{!privacyMode && data.title?.trim() ? data.title.trim() : t('brandFallback')}</h1>
            <span className="bb-ops-site">{!privacyMode && data.title?.trim() ? t('brandFallback') : title}</span>
          </div>

          <div className="bb-seg" role="group" aria-label={lang === 'en' ? 'View Mode' : '视图切换'}>
            <button type="button" className={mode === '3d' ? 'is-active' : ''} onClick={() => handleModeChange('3d')}>
              <Globe size={12} />
              <span>{t('view3d')}</span>
            </button>
            <button type="button" className={mode === 'radar' ? 'is-active' : ''} onClick={() => handleModeChange('radar')}>
              <Radio size={12} />
              <span>{t('viewRadar')}</span>
            </button>
            <button type="button" className={mode === '2d' ? 'is-active' : ''} onClick={() => handleModeChange('2d')}>
              <MapIcon size={12} />
              <span>{t('view2d')}</span>
            </button>
            {topologyAvailable && (
              <button type="button" className={mode === 'topology' ? 'is-active' : ''} onClick={() => handleModeChange('topology')}>
                <Network size={12} />
                <span>{t('viewTopology')}</span>
              </button>
            )}
            <button type="button" className={mode === 'overview' ? 'is-active' : ''} onClick={() => handleModeChange('overview')}>
              <LayoutGrid size={12} />
              <span>{t('viewOverview')}</span>
            </button>
          </div>
        </div>

        {/* Center Live Mission Telemetry Strip (Commander style) */}
        <div className="bb-ops-center bb-mono">
          {/* ALL NOMINAL 原本只表示「没有沙盘断缆」；有节点离线时如实提示 */}
          <span className={`bb-ops-status ${cutIds.size > 0 || error || offlineCount > 0 ? 'is-sandbox' : ''}`}>
            {error
              ? 'RECONNECTING'
              : fromSnapshot
                ? 'SNAPSHOT CACHE'
                : cutIds.size > 0
                  ? `SANDBOX · ${cutIds.size} CUT`
                  : offlineCount > 0
                    ? `${offlineCount} OFFLINE`
                    : 'ALL NOMINAL'}
          </span>
          <span className="bb-ops-div">·</span>
          <span>
            <b>{graph.realStationCount - offlineCount}</b>/{graph.realStationCount} ON
          </span>
          <span className="bb-ops-div bb-ops-cpu-part">·</span>
          <span className="bb-ops-cpu-part">CPU {avgCpuPct}%</span>
          <span className="bb-ops-div bb-ops-flow-part">·</span>
          <span className="bb-ops-flow bb-ops-flow-part">
            ↓{formatSpeedCompact(graph.totalDownSpeed)} ↑{formatSpeedCompact(graph.totalUpSpeed)}
          </span>
          {clockText && (
            <>
              <span className="bb-ops-div bb-ops-clock-part">·</span>
              <span className="bb-ops-clock bb-ops-clock-part">UTC+8 {clockText}</span>
            </>
          )}
        </div>

        {/* Right Controls: Compact Toggles + Route Capsule + Theme */}
        <div className="bb-ops-right">
          {mode !== 'topology' && mode !== 'overview' && (
            <>
              <button
                type="button"
                className={`bb-ops-icon-btn ${showAllFlow ? 'is-active' : ''}`}
                title={showAllFlow ? '当前：全网流光（点击聚焦单链）' : '当前：聚焦单链（点击显示全网流光）'}
                onClick={() => setShowAllFlow((v) => !v)}
              >
                <Sparkles size={13} />
              </button>
              {mode === '3d' && (
                <>
                  <button
                    type="button"
                    className={`bb-ops-icon-btn ${autoOrbit ? 'is-active' : ''}`}
                    title="开启/暂停 3D 地球缓慢自转"
                    onClick={() => setAutoOrbit((v) => !v)}
                  >
                    <Compass size={13} />
                  </button>
                  {!webglFallback && (
                    <button
                      type="button"
                      className={`bb-ops-icon-btn ${horizonTilt ? 'is-active' : ''}`}
                      title={horizonTilt ? '低角度透视（点击切正球俯视）' : '正球俯视（点击切低角度透视）'}
                      onClick={() => setHorizonTilt((v) => !v)}
                    >
                      <Eye size={13} />
                    </button>
                  )}
                </>
              )}
            </>
          )}

          <button
            type="button"
            className="bb-ops-icon-btn"
            title={colorMode === 'dark' ? t('colorLight') : t('colorDark')}
            aria-label={colorMode === 'dark' ? t('colorLight') : t('colorDark')}
            onClick={() => setColorMode(colorMode === 'dark' ? 'light' : 'dark')}
          >
            {colorMode === 'dark' ? <Sun size={13} /> : <Moon size={13} />}
          </button>

          <button
            type="button"
            className="bb-ops-icon-btn bb-lang-btn bb-mono"
            title={lang === 'zh' ? 'Switch to English' : '切换中文'}
            onClick={() => setLang(lang === 'zh' ? 'en' : 'zh')}
          >
            {t('langSwitch')}
          </button>

          <button
            type="button"
            className={`bb-ops-icon-btn ${privacyMode ? 'is-privacy' : ''}`}
            title={privacyMode ? t('privacyOn') : t('privacyOff')}
            onClick={() => setPrivacyMode((v) => !v)}
          >
            <EyeOff size={13} />
          </button>

          {mode !== 'topology' && mode !== 'overview' && (
            <button
              type="button"
              className={`bb-ops-icon-btn ${fleetOpen ? 'is-active' : ''}`}
              title="展开/收起右侧 FLEET STATUS 实时机群栏 (快捷键 / 或 ⌘K)"
              onClick={() => setFleetOpen((v) => !v)}
            >
              <PanelRight size={13} />
            </button>
          )}

          {/* Route Endpoint Selector Pill */}
          {mode !== 'overview' && (
          <div className="bb-route-wrap">
            <button
              type="button"
              className="bb-route-pill bb-ops-route-pill"
              onClick={() => setRoutePickerOpen((v) => !v)}
              aria-expanded={routePickerOpen}
            >
              <span className="bb-route-code">{route.from?.code || '---'}</span>
              <span className="bb-route-arrow">→</span>
              <span className="bb-route-code is-dst">{route.to?.code || '---'}</span>
              <ChevronDown size={13} className={`bb-chev ${routePickerOpen ? 'is-open' : ''}`} />
            </button>

            {routePickerOpen && (
              <div className="bb-route-popover">
                <div className="bb-pop-head">
                  <span>选择实测转发链路 / 起终点</span>
                  <button
                    type="button"
                    className="bb-icon-btn"
                    title="互换起终点"
                    onClick={() => {
                      setFromId(toId)
                      setToId(fromId)
                    }}
                  >
                    <ArrowLeftRight size={13} />
                  </button>
                </div>

                <div className="bb-pop-endpoints">
                  <label>
                    <span>起点</span>
                    <select value={fromId || ''} onChange={(e) => setFromId(e.target.value)}>
                      {graph.stations.map((s, idx) => (
                        <option key={s.id} value={s.id}>
                          [{s.code}] {displayStationName(s, privacyMode, idx)}{!s.online ? ' (离线)' : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    <span>终点</span>
                    <select value={toId || ''} onChange={(e) => setToId(e.target.value)}>
                      {graph.stations.map((s, idx) => (
                        <option key={s.id} value={s.id}>
                          [{s.code}] {displayStationName(s, privacyMode, idx)}{!s.online ? ' (离线)' : ''}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>

                {graph.presets.length > 0 && (
                  <div className="bb-pop-presets">
                    <div className="bb-pop-section-label">主控转发链快捷路由</div>
                    <div className="bb-pop-list">
                      {graph.presets.map((preset, idx) => {
                        const active = preset.fromId === fromId && preset.toId === toId
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            className={`bb-preset-item ${active ? 'is-active' : ''}`}
                            onClick={() => {
                              setFromId(preset.fromId)
                              setToId(preset.toId)
                              setRoutePickerOpen(false)
                            }}
                          >
                            <span className="bb-preset-name">{displayChainLabel(preset.label, privacyMode, idx)}</span>
                            {preset.e2eMs ? <span className="bb-mono">{Math.round(preset.e2eMs)} ms</span> : null}
                          </button>
                        )
                      })}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>
          )}

          {!data.block_login && (
            <a
              className="bb-ops-admin-btn"
              href={adminUrl ?? '/admin'}
              title={lang === 'en' ? 'Open Admin Dashboard' : '打开 monitor 管理后台'}
            >
              <LayoutDashboard size={13} />
              <span>{t('adminPanel')}</span>
            </a>
          )}
        </div>
      </header>

      {error && updatedAt === undefined && <div className="bb-ops-error">{error}</div>}

      {/* ============================================================
          MAIN SPLIT WORKSPACE: Left Stage (3D/2D/Topology/Overview) + Right FLEET STATUS Stream
          ============================================================ */}
      <div className="bb-workspace-split">
        <main className="bb-stage-area">
          <Suspense
            fallback={
              <div className="bb-stage-loading" role="status" aria-live="polite">
                <span className="bb-stage-loading-dot" />
                <span>{lang === 'en' ? 'Loading view…' : '正在加载视图…'}</span>
              </div>
            }
          >
          {mode === 'overview' ? (
            <BackboneFleetOverview
              key={overviewTab}
              data={data}
              privacyMode={privacyMode}
              initialTab={overviewTab}
            />
          ) : mode === 'topology' ? (
            <BackboneTopology
              graph={graph}
              route={route}
              forward={data.forward}
              cutIds={cutIds}
              showAllFlow={showAllFlow}
              privacyMode={privacyMode}
              fromId={fromId}
              toId={toId}
              onSetFrom={setFromId}
              onSetTo={setToId}
              onToggleCut={toggleCut}
              onOpenForwardMonitor={() => {
                setOverviewTab('forward')
                handleModeChange('overview')
              }}
            />
          ) : mode === 'radar' ? (
            <BackboneOrbitRadar
              graph={graph}
              cutIds={cutIds}
              hoveredStationId={hoveredStationId}
              privacyMode={privacyMode}
              autoOrbit={autoOrbit}
              zoom={zoom}
              resetSignal={resetSignal}
              onZoomChange={setZoom}
              onSelectStation={(id) => {
                setSelectedStationId(id)
                setSelectedHubCode(null)
              }}
              onHoverStation={setHoveredStationId}
            />
          ) : mode === '3d' && !webglFallback ? (
            <BackboneGlobe3D
              graph={graph}
              route={route}
              forwardChains={data.forward}
              zoom={zoom}
              resetSignal={resetSignal}
              focusTarget={focusTarget}
              showAllFlow={showAllFlow}
              autoOrbit={autoOrbit}
              horizonTilt={horizonTilt}
              cutIds={cutIds}
              hoveredFiberId={hoveredFiberId}
              hoveredStationId={hoveredStationId}
              selectedHubCode={selectedHubCode}
              onZoomChange={setZoom}
              onSelectStation={(id) => {
                setSelectedStationId(id)
                if (id) setSelectedHubCode(null)
                setRoutePickerOpen(false)
              }}
              onSelectHub={(code) => {
                setSelectedHubCode(code)
                if (code) setSelectedStationId(null)
                setRoutePickerOpen(false)
              }}
              onHoverFiber={setHoveredFiberId}
              onToggleCut={toggleCut}
              onDoubleClickHub={(hub) => {
                const targetZ = Math.max(zoom, 1.85)
                setZoom(targetZ)
                setFocusTarget({ coords: [...hub.coords], zoom: targetZ, seq: Date.now() })
                setSelectedHubCode(hub.code)
                setAutoOrbit(false)
              }}
              onUserInteract={() => setAutoOrbit(false)}
              onWebGLUnavailable={() => setWebglFallback(true)}
            />
          ) : (
            <BackboneMap
              graph={graph}
              route={route}
              mode={mode}
              zoom={zoom}
              resetSignal={resetSignal}
              focusTarget={focusTarget}
              showAllFlow={showAllFlow}
              autoOrbit={autoOrbit}
              cutIds={cutIds}
              hoveredFiberId={hoveredFiberId}
              hoveredStationId={hoveredStationId}
              selectedStationId={selectedStationId}
              selectedHubCode={selectedHubCode}
              onZoomChange={setZoom}
              onSelectStation={(id) => {
                setSelectedStationId(id)
                if (id) setSelectedHubCode(null)
                setRoutePickerOpen(false)
              }}
              onSelectHub={(code) => {
                setSelectedHubCode(code)
                if (code) setSelectedStationId(null)
                setRoutePickerOpen(false)
              }}
              onHoverFiber={setHoveredFiberId}
              onToggleCut={toggleCut}
              onDoubleClickHub={(hub) => {
                const targetZ = Math.max(zoom, 2.55)
                setZoom(targetZ)
                setFocusTarget({ coords: [...hub.coords], zoom: targetZ, seq: Date.now() })
                setSelectedHubCode(null)
                setAutoOrbit(false)
              }}
              onUserInteract={() => setAutoOrbit(false)}
            />
          )}
          </Suspense>

          {/* Subtle Optical Spectrum Legend (top-left of 3D/2D stage) */}
          {isMapStage && (
            <div className="bb-stage-legend">
              <span><i style={{ background: '#38bdf8' }} />电 CN2 GIA</span>
              <span><i style={{ background: '#a78bfa' }} />联 9929/10099</span>
              <span><i style={{ background: '#e8c47a' }} />移 CMIN2</span>
              <span><i style={{ background: '#34d399' }} />IEPL 专线</span>
              <span><i style={{ background: '#f43f5e' }} />离线 / 断缆</span>
            </div>
          )}

          {/* BOTTOM-LEFT HUD inside stage: Hero Latency + Velocity Sparkline + Traceroute */}
          {isMapStage && (
            <aside className="bb-hud-bl bb-stage-bl" aria-label="路由遥测与逐跳追踪">
              <div className="bb-hero-metric">
                {route.reachable ? (
                  <>
                    <div className="bb-hero-num-row">
                      <span className="bb-hero-num">{animPrimaryMs.toFixed(1)}</span>
                      <span className="bb-hero-unit">ms</span>
                      {route.rerouted && route.deltaMs !== 0 && (
                        <span className={`bb-delta-badge ${route.deltaMs > 0 ? 'is-worse' : 'is-better'}`}>
                          {route.deltaMs > 0 ? `+${route.deltaMs.toFixed(1)}` : route.deltaMs.toFixed(1)} ms
                        </span>
                      )}
                    </div>
                    <div className="bb-hero-sub">
                      <span>{animRttMs.toFixed(1)} ms RTT</span>
                      <span>·</span>
                      <span>{Math.round(animDistanceKm).toLocaleString()} km</span>
                      <span>·</span>
                      <span>{route.rerouted ? 'Rerouted' : 'Outbound'}</span>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="bb-hero-num-row">
                      <span className="bb-hero-num is-fault">FAULT</span>
                    </div>
                    <div className="bb-hero-sub is-fault">
                      当前起终点间全部路径已被切断或离线
                    </div>
                  </>
                )}
              </div>

              {route.reachable && route.sparkline.length > 0 && (
                <VelocitySparkline route={route} />
              )}

              <div className="bb-trace-panel">
                <button
                  type="button"
                  className="bb-trace-header"
                  onClick={() => setTracerouteOpen((v) => !v)}
                  aria-expanded={tracerouteOpen}
                >
                  <div className="bb-trace-title">
                    <span>Traceroute</span>
                    <span className="bb-count-badge">{route.hops.length} hops</span>
                    {route.faultHops.length > 0 && (
                      <span className="bb-count-badge is-fault">{route.faultHops.length} fault</span>
                    )}
                  </div>
                  {tracerouteOpen ? <ChevronUp size={14} /> : <ChevronDown size={14} />}
                </button>

                {tracerouteOpen && (
                  <div className="bb-trace-list">
                    {route.faultHops.map((hop) => (
                      <div
                        key={`fault:${hop.fiberId}`}
                        className="bb-trace-row is-fault"
                        onMouseEnter={() => setHoveredFiberId(hop.fiberId)}
                        onMouseLeave={() => setHoveredFiberId(null)}
                      >
                        <span className="bb-hop-mark is-fault">×</span>
                        <span className="bb-hop-name" title={hop.label}>{hop.label}</span>
                        <span className="bb-hop-fault-tag">{hop.faultReason === 'Offline' ? 'Offline' : 'Fault'}</span>
                        {cutIds.has(hop.fiberId) && (
                          <button
                            type="button"
                            className="bb-hop-btn is-restore"
                            title="恢复此光缆段"
                            onClick={() => toggleCut(hop.fiberId)}
                          >
                            <RotateCcw size={11} />
                          </button>
                        )}
                      </div>
                    ))}

                    {route.hops.map((hop) => (
                      <div
                        key={`hop:${hop.fiberId}`}
                        className={`bb-trace-row ${hoveredFiberId === hop.fiberId ? 'is-hovered' : ''}`}
                        onMouseEnter={() => setHoveredFiberId(hop.fiberId)}
                        onMouseLeave={() => setHoveredFiberId(null)}
                      >
                        <span className="bb-hop-mark">~</span>
                        <span className="bb-hop-name" title={`${hop.fromCode} → ${hop.toCode} · ${hop.label}${hop.measured ? '（实测）' : '（估算）'}`}>
                          {hop.label}
                        </span>
                        {!hop.measured && <span className="bb-est-tag" title="按地理距离估算">估</span>}
                        <span className="bb-hop-ms bb-mono">{hop.latencyMs.toFixed(1)} ms</span>
                        <button
                          type="button"
                          className="bb-hop-btn"
                          title="模拟剪断此段光缆，测试自动绕行"
                          aria-label={`剪断 ${hop.label}`}
                          onClick={() => toggleCut(hop.fiberId)}
                        >
                          <Scissors size={11} />
                        </button>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </aside>
          )}

          {/* Outage Sandbox Scenarios Popover (opened cleanly from bottom bar) */}
          {mode !== 'topology' && mode !== 'overview' && scenariosOpen && (
            <div className="bb-scenarios-popover" role="dialog" aria-label="故障演练沙盘">
              <div className="bb-pop-head">
                <span>本地断缆沙盘演练（不影响线上）</span>
                <button type="button" className="bb-icon-btn" onClick={() => setScenariosOpen(false)}>
                  <X size={13} />
                </button>
              </div>
              <div className="bb-scenarios-list">
                {graph.scenarios.map((scenario) => {
                  const active = scenario.cutIds.length > 0 && scenario.cutIds.every((id) => cutIds.has(id))
                  return (
                    <button
                      key={scenario.id}
                      type="button"
                      className={`bb-scenario-item ${active ? 'is-active' : ''}`}
                      onClick={() => toggleScenario(scenario.cutIds)}
                    >
                      <div className="bb-scenario-head">
                        <strong>{scenario.label}</strong>
                        <span className={`bb-scenario-chip ${active ? 'is-active' : ''}`}>
                          {active ? 'ACTIVE' : 'SIMULATE'}
                        </span>
                      </div>
                      <p>{scenario.subtitle}</p>
                    </button>
                  )
                })}
              </div>
            </div>
          )}

          {/* Regional Hub Breakdown Card (clicking a multi-server city on the 3D globe) */}
          {mode !== 'overview' && selectedHub && (
            <HubClusterCard
              hub={selectedHub}
              cutIds={cutIds}
              fromId={fromId}
              toId={toId}
              privacyMode={privacyMode}
              onSetFrom={(id) => setFromId(id)}
              onSetTo={(id) => setToId(id)}
              onHoverStation={setHoveredStationId}
              onToggleCut={toggleCut}
              onClose={() => setSelectedHubCode(null)}
            />
          )}

          {/* Single Station Action Card */}
          {mode !== 'overview' && selectedStation && mode !== 'radar' && (
            <StationActionCard
              station={selectedStation}
              isCut={cutIds.has(selectedStation.id)}
              isFrom={selectedStation.id === fromId}
              isTo={selectedStation.id === toId}
              privacyMode={privacyMode}
              onSetFrom={() => setFromId(selectedStation.id)}
              onSetTo={() => setToId(selectedStation.id)}
              onToggleCut={() => toggleCut(selectedStation.id)}
              onClose={() => setSelectedStationId(null)}
            />
          )}
        </main>

        {/* ============================================================
            COMMANDER PERSISTENT RIGHT `FLEET STATUS` LIVE STREAM SIDEBAR
            ============================================================ */}
        {mode !== 'topology' && mode !== 'overview' && fleetOpen && (
          <aside className="bb-fleet-sidebar" aria-label="FLEET STATUS 实时机群侧栏">
            <div className="bb-fs-head">
              <div className="bb-fs-title">
                <span>FLEET STATUS</span>
                <em className="bb-mono">
                  <b>{graph.realStationCount - offlineCount} ON</b>
                  {offlineCount > 0 && <i className="is-off"> · {offlineCount} OFF</i>}
                </em>
              </div>
              <div className="bb-fs-sort" role="group" aria-label="排序方式">
                {([
                  ['default', '分类'],
                  ['ping', '延迟'],
                  ['flow', '流量'],
                  ['cpu', 'CPU'],
                ] as const).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={fleetSort === key ? 'is-active' : ''}
                    onClick={() => setFleetSort(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            {/* Glassmorphism v3.4 Power Search Bar (/ or Cmd+K) */}
            <label className="bb-fs-search">
              <Search size={12} />
              <input
                ref={searchInputRef}
                type="search"
                placeholder="搜 9929|CN2  -US  家宽  gpt  离线…"
                value={fleetQuery}
                onChange={(e) => setFleetQuery(e.target.value)}
              />
              <kbd className="bb-mono">⌘K</kbd>
            </label>

            {/* Category Filter Tabs */}
            <div className="bb-fs-tabs">
              {([
                ['all', `全部 ${graph.realStationCount}`],
                ['relay', '三网中转'],
                ['residential', '原生家宽'],
                ['landing', '落地'],
                ['offline', `离线 ${offlineCount}`],
              ] as const).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={fleetFilter === key ? 'is-active' : ''}
                  onClick={() => setFleetFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* Live Stream Server Rows */}
            <div className="bb-fs-list">
              {filteredFleet.map((station, idx) => {
                const isCut = cutIds.has(station.id)
                const down = !station.online || isCut
                const profile = resolveStationCarrier(station)
                const rolling = summarizeRollingPing(station.server?.ping)
                const showMs = rolling.avgMs ?? station.pingMs
                const isSelected = selectedStationId === station.id || hoveredStationId === station.id

                return (
                  <div
                    key={station.id}
                    className={`bb-fs-row ${down ? 'is-down' : ''} ${isSelected ? 'is-focus' : ''}`}
                    onMouseEnter={() => setHoveredStationId(station.id)}
                    onMouseLeave={() => setHoveredStationId((cur) => (cur === station.id ? null : cur))}
                    onClick={() => {
                      const hub = graph.hubMap.get(station.code)
                      if (hub) {
                        const targetZ = Math.max(zoom, 1.55)
                        setZoom(targetZ)
                        setFocusTarget({ coords: [...hub.coords], zoom: targetZ, seq: Date.now() })
                        setAutoOrbit(false)
                      }
                      setSelectedHubCode(null)
                      setSelectedStationId(station.id)
                    }}
                  >
                    <div className="bb-fs-row-top">
                      <i className={`bb-dot ${down ? 'is-down' : 'is-up'}`} />
                      <span className="bb-fs-flag">{countryFlag(station.country)}</span>
                      {!privacyMode && station.server?.provider_logo && (
                        <ProviderLogo
                          path={station.server.provider_logo}
                          name={station.providerName}
                          size={14}
                        />
                      )}
                      <strong title={displayStationFullName(station, privacyMode, idx)}>
                        {displayStationName(station, privacyMode, idx)}
                      </strong>
                      <div className="bb-fs-ping bb-mono">
                        {down ? (
                          <span className="is-down">{isCut ? 'SIM CUT' : 'OFFLINE'}</span>
                        ) : (
                          <>
                            {rolling.lossPct > 0 && <span className="bb-fs-loss">{rolling.lossPct}%丢</span>}
                            <span>{showMs !== undefined && showMs !== null ? `${showMs.toFixed(1)} ms` : station.code}</span>
                          </>
                        )}
                      </div>
                    </div>

                    {/* Full 3-Carrier Return Route Chips */}
                    {profile.carriers.length > 0 && (
                      <div className="bb-tri-chips bb-mono">
                        {profile.carriers.map((c) => (
                          <span
                            key={c.code}
                            className={`bb-tri-chip ${c.premium ? 'is-premium' : ''}`}
                            style={{ '--chip-color': c.color } as React.CSSProperties}
                          >
                            <em>{c.shortPrefix}</em>
                            <b>{/^(unknown|回程未知)$/i.test(c.routeType.trim()) ? '未知' : c.routeType}</b>
                          </span>
                        ))}
                      </div>
                    )}

                    {/* Real AI & Streaming Unlock Micro-Badges */}
                    <UnlockMicroBadges unlocks={station.server?.unlocks} compact />

                    {/* Calibrated Multi-ISP Smooth Cubic Bezier Ping Sparkline + Live Telemetry */}
                    <div className="bb-fs-row-bot bb-mono">
                      <CalibratedPingSparkline series={station.server?.ping} width={96} height={18} />
                      <div className="bb-fs-stats">
                        <span>CPU {station.cpuPct !== undefined ? `${Math.round(station.cpuPct)}%` : '—'}</span>
                        <span className="bb-fs-speed">{formatSpeedCompact(station.uploadSpeed + station.downloadSpeed)}</span>
                      </div>
                      <div className="bb-fs-row-btns" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          className={isCut ? 'is-restore' : ''}
                          title={isCut ? '恢复模拟节点' : '模拟切断此节点'}
                          onClick={() => toggleCut(station.id)}
                        >
                          {isCut ? <RotateCcw size={10} /> : <Scissors size={10} />}
                        </button>
                        {station.serverIndex !== null && (
                          <button type="button" title="打开详情页" onClick={() => openServerDetail(station.serverIndex!)}>
                            <ExternalLink size={10} />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )
              })}

              {filteredFleet.length === 0 && (
                <div className="bb-fs-empty">没有匹配「{fleetQuery}」的节点，试试 `CN2|9929` 或 `家宽`</div>
              )}
            </div>
          </aside>
        )}
      </div>

      {/* ============================================================
          COMMANDER BOTTOM `LIVE FEED` & CORRIDOR CONTROL BAR (36px)
          ============================================================ */}
      {mode !== 'topology' && mode !== 'overview' && (
        <footer className="bb-feed-bar">
          <div className="bb-feed-left">
            <span className={`bb-feed-tag bb-mono ${cutIds.size > 0 ? 'is-sandbox' : ''}`}>
              <i className={`bb-dot ${cutIds.size > 0 ? 'is-down' : 'is-up'}`} />
              LIVE FEED
            </span>
            <div className="bb-feed-items bb-mono">
              {liveFeedItems.map((item) => (
                <span key={item.id} className={`bb-feed-item is-${item.tone}`}>
                  {item.text}
                </span>
              ))}
            </div>
            {cutIds.size > 0 && (
              <button type="button" className="bb-feed-restore" onClick={restoreAll}>
                <RotateCcw size={11} /> 恢复全部 ({cutIds.size})
              </button>
            )}
          </div>

          <div className="bb-feed-right">
            <div className="bb-feed-corridors">
              <button
                type="button"
                onClick={() => {
                  if (graph.presets[0]) {
                    setFromId(graph.presets[0].fromId)
                    setToId(graph.presets[0].toId)
                  }
                  setZoom(1.18)
                  setResetSignal((n) => n + 1)
                  setSelectedHubCode(null)
                  setAutoOrbit(false)
                }}
              >
                🌐 全局视角
              </button>
              {quickJumpHubs.map((hub) => (
                <button
                  key={hub.code}
                  type="button"
                  onClick={() => {
                    setZoom(1.7)
                    setFocusTarget({ coords: [...hub.coords], zoom: 1.7, seq: Date.now() })
                    setSelectedStationId(null)
                    setSelectedHubCode(hub.code)
                    setAutoOrbit(false)
                  }}
                >
                  {countryFlag(hub.country)} {hub.cityZh || hub.city}
                  {hub.realCount > 1 ? ` (${hub.realCount})` : ''}
                </button>
              ))}
            </div>

            <button
              type="button"
              className={`bb-feed-sandbox-btn ${scenariosOpen || activeScenarioCount > 0 ? 'is-active' : ''}`}
              onClick={() => setScenariosOpen((v) => !v)}
            >
              <ShieldAlert size={12} />
              <span>沙盘演练{activeScenarioCount > 0 ? ` (${activeScenarioCount})` : ''}</span>
            </button>

            <div className="bb-feed-zoom" role="group" aria-label="缩放控制">
              <button
                type="button"
                title="缩小"
                onClick={() => setZoom((z) => Math.max(BACKBONE_ZOOM_MIN, Math.round((z / 1.25) * 100) / 100))}
              >
                <Minus size={12} />
              </button>
              <span className="bb-mono">{zoom >= 10 ? zoom.toFixed(0) : zoom.toFixed(1)}×</span>
              <button
                type="button"
                title="放大"
                onClick={() => {
                  const maxZ =
                    mode === '3d'
                      ? BACKBONE_3D_ZOOM_MAX
                      : mode === '2d'
                        ? BACKBONE_2D_ZOOM_MAX
                        : BACKBONE_ZOOM_MAX
                  setZoom((z) => Math.min(maxZ, Math.round((z * 1.25) * 100) / 100))
                }}
              >
                <Plus size={12} />
              </button>
              <button
                type="button"
                title="重置视角"
                onClick={() => {
                  setZoom(mode === '3d' ? 1.18 : 1.25)
                  setResetSignal((n) => n + 1)
                }}
              >
                <RotateCcw size={11} />
              </button>
            </div>
          </div>
        </footer>
      )}

      {/* Mobile-First Bottom Navigation Bar (shown on <= 760px viewports) */}
      <nav className="bb-mobile-nav" aria-label={lang === 'en' ? 'Mobile Navigation' : '移动端视图切换'}>
        <button type="button" className={mode === 'overview' ? 'is-active' : ''} onClick={() => handleModeChange('overview')}>
          <LayoutGrid size={16} />
          <span>{t('viewOverview')}</span>
        </button>
        <button type="button" className={mode === '3d' ? 'is-active' : ''} onClick={() => handleModeChange('3d')}>
          <Globe size={16} />
          <span>{t('view3d')}</span>
        </button>
        <button type="button" className={mode === 'radar' ? 'is-active' : ''} onClick={() => handleModeChange('radar')}>
          <Radio size={16} />
          <span>{t('viewRadar')}</span>
        </button>
        {topologyAvailable ? (
          <button type="button" className={mode === 'topology' ? 'is-active' : ''} onClick={() => handleModeChange('topology')}>
            <Network size={16} />
            <span>{t('viewTopology')}</span>
          </button>
        ) : (
          <button type="button" className={mode === '2d' ? 'is-active' : ''} onClick={() => handleModeChange('2d')}>
            <MapIcon size={16} />
            <span>{t('view2d')}</span>
          </button>
        )}
      </nav>
    </div>
    </BackboneUiContext.Provider>
  )
}

function VelocitySparkline({ route }: { route: ActiveRouteTelemetry }) {
  const pts = route.sparkline
  const width = 248
  const height = 38
  const maxV = Math.max(204000, ...pts.map((p) => p.velocityKmS))
  const coords = pts.map((p, idx) => {
    const x = pts.length <= 1 ? width / 2 : (idx / (pts.length - 1)) * width
    const norm = p.velocityKmS / Math.max(1, maxV)
    const y = height - 4 - norm * (height - 10)
    return { x, y }
  })

  let linePath = ''
  coords.forEach((pt, idx) => {
    if (idx === 0) linePath = `M${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`
    else {
      const prev = coords[idx - 1]
      const midX = (prev.x + pt.x) / 2
      linePath += ` C${midX.toFixed(1)} ${prev.y.toFixed(1)}, ${midX.toFixed(1)} ${pt.y.toFixed(1)}, ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`
    }
  })
  const areaPath = coords.length > 1
    ? `${linePath} L${coords[coords.length - 1].x.toFixed(1)} ${height} L${coords[0].x.toFixed(1)} ${height} Z`
    : ''
  const velocityK = Math.round(route.velocityKmS / 1000)

  return (
    <div className="bb-spark">
      <div className="bb-spark-head">
        <span>Velocity</span>
        <div className="bb-spark-val bb-mono">
          <strong>{velocityK}k km/s</strong>
          <span>{route.percentC.toFixed(1)}% c</span>
        </div>
      </div>
      <svg className="bb-spark-svg" viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none">
        <defs>
          <linearGradient id="bb-spark-fill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="rgba(56, 189, 248, 0.32)" />
            <stop offset="100%" stopColor="rgba(56, 189, 248, 0.0)" />
          </linearGradient>
        </defs>
        <line x1="0" y1={height * 0.5} x2={width} y2={height * 0.5} stroke="rgba(148, 163, 184, 0.14)" strokeDasharray="3 3" strokeWidth="0.7" />
        {areaPath && <path d={areaPath} fill="url(#bb-spark-fill)" />}
        {linePath && <path d={linePath} fill="none" stroke="rgba(56, 189, 248, 0.42)" strokeWidth="3.0" />}
        {linePath && <path d={linePath} fill="none" stroke="#bae6fd" strokeWidth="1.4" />}
        {linePath && (
          <circle r="2.2" fill="#f0f9ff">
            <animateMotion dur="3.4s" repeatCount="indefinite" path={linePath} />
          </circle>
        )}
      </svg>
      <div className="bb-spark-axis bb-mono">
        <span>{route.from?.code || ''}</span>
        <span className="bb-spark-ref">c/n · 204k km/s</span>
        <span>{route.to?.code || ''}</span>
      </div>
    </div>
  )
}

function StationActionCard({
  station,
  isCut,
  isFrom,
  isTo,
  privacyMode,
  onSetFrom,
  onSetTo,
  onToggleCut,
  onClose,
}: {
  station: BackboneStation
  isCut: boolean
  isFrom: boolean
  isTo: boolean
  privacyMode: boolean
  onSetFrom: () => void
  onSetTo: () => void
  onToggleCut: () => void
  onClose: () => void
}) {
  const carrierProf = resolveStationCarrier(station)
  const rolling = summarizeRollingPing(station.server?.ping)
  return (
    <div className="bb-station-card" role="dialog" aria-label={displayStationName(station, privacyMode)}>
      <div className="bb-station-card-head">
        <div>
          <div className="bb-station-card-title">
            <i className={`bb-dot ${!station.online || isCut ? 'is-down' : 'is-up'}`} />
            <span>{countryFlag(station.country)}</span>
            <strong>{displayStationName(station, privacyMode)}</strong>
            <span className="bb-mono bb-code-tag">{station.code}</span>
          </div>
          <div className="bb-station-card-sub">
            {station.cityZh} · {station.city}
            {!privacyMode && station.providerName ? ` · ${station.providerName}` : ''}
          </div>
        </div>
        <button type="button" className="bb-icon-btn" onClick={onClose} aria-label="关闭节点卡片">
          <X size={14} />
        </button>
      </div>

      {carrierProf.carriers.length > 0 && (
        <div className="bb-tri-chips bb-mono" style={{ marginTop: 8 }}>
          {carrierProf.carriers.map((c) => (
            <span
              key={c.code}
              className={`bb-tri-chip ${c.premium ? 'is-premium' : ''}`}
              style={{ '--chip-color': c.color } as React.CSSProperties}
            >
              <em>{c.shortPrefix}</em>
              <b>{/^(unknown|回程未知)$/i.test(c.routeType.trim()) ? '未知' : c.routeType}</b>
            </span>
          ))}
        </div>
      )}

      <div style={{ marginTop: 6 }}>
        <UnlockMicroBadges unlocks={station.server?.unlocks} />
      </div>

      {!station.virtual && (
        <div className="bb-station-metrics bb-mono">
          <div>
            <span>1H AVG PING</span>
            <strong>
              {(rolling.avgMs ?? station.pingMs) !== undefined
                ? `${(rolling.avgMs ?? station.pingMs)!.toFixed(1)} ms`
                : '—'}
              {rolling.lossPct > 0 ? ` (${rolling.lossPct}% 丢)` : ''}
            </strong>
          </div>
          <div>
            <span>LIVE SPARK</span>
            <CalibratedPingSparkline series={station.server?.ping} width={116} height={18} />
          </div>
          <div>
            <span>CPU / MEM</span>
            <strong>
              {station.cpuPct !== undefined ? `${Math.round(station.cpuPct)}%` : '—'}
              {' / '}
              {station.memPct !== undefined ? `${Math.round(station.memPct)}%` : '—'}
            </strong>
          </div>
          <div>
            <span>FLOW</span>
            <strong>{formatSpeedCompact(station.uploadSpeed + station.downloadSpeed)}</strong>
          </div>
        </div>
      )}

      <div className="bb-station-card-actions">
        <button type="button" className={isFrom ? 'is-active' : ''} onClick={onSetFrom}>
          设为起点
        </button>
        <button type="button" className={isTo ? 'is-active' : ''} onClick={onSetTo}>
          设为终点
        </button>
        <button type="button" className={isCut ? 'is-restore' : 'is-danger'} onClick={onToggleCut}>
          {isCut ? <><RotateCcw size={12} /> 恢复</> : <><Scissors size={12} /> 切断</>}
        </button>
        {station.serverIndex !== null && (
          <button type="button" onClick={() => openServerDetail(station.serverIndex!)}>
            <ExternalLink size={12} /> 详情
          </button>
        )}
      </div>
    </div>
  )
}

function HubClusterCard({
  hub,
  cutIds,
  fromId,
  toId,
  privacyMode,
  onSetFrom,
  onSetTo,
  onHoverStation,
  onToggleCut,
  onClose,
}: {
  hub: BackboneHub
  cutIds: ReadonlySet<string>
  fromId: string | null
  toId: string | null
  privacyMode: boolean
  onSetFrom: (id: string) => void
  onSetTo: (id: string) => void
  onHoverStation: (id: string | null) => void
  onToggleCut: (id: string) => void
  onClose: () => void
}) {
  const relays = hub.stations.filter((s) => s.category === 'relay')
  const landings = hub.stations.filter((s) => s.category !== 'relay')
  const sections: Array<{ title: string; items: BackboneStation[] }> = [
    ...(relays.length ? [{ title: `中转入口 · ${relays.length}`, items: relays }] : []),
    ...(landings.length ? [{ title: `落地与节点 · ${landings.length}`, items: landings }] : []),
  ]

  return (
    <div className="bb-hub-card" role="dialog" aria-label={`${hub.cityZh} 节点集群`}>
      <div className="bb-hub-card-head">
        <div>
          <div className="bb-station-card-title">
            <span className="bb-mono bb-code-tag">{hub.code}</span>
            <strong>{hub.cityZh} · {hub.city}</strong>
            <span className="bb-count-badge">{hub.realCount} 台</span>
          </div>
          <div className="bb-station-card-sub">
            在线 {hub.onlineCount}/{hub.realCount}
            {hub.bestPingMs ? ` · 最低延迟 ${hub.bestPingMs} ms` : ''}
          </div>
        </div>
        <button type="button" className="bb-icon-btn" onClick={onClose} aria-label="关闭集群面板">
          <X size={14} />
        </button>
      </div>

      <div className="bb-hub-sections">
        {sections.map((section) => (
          <div key={section.title} className="bb-hub-section">
            <div className="bb-hub-section-label">{section.title}</div>
            <div className="bb-hub-list">
              {section.items.map((station, idx) => {
                const isCut = cutIds.has(station.id)
                const offline = !station.online || isCut
                const carrierProf = resolveStationCarrier(station)
                return (
                  <div
                    key={station.id}
                    className={`bb-hub-row ${offline ? 'is-down' : ''}`}
                    onMouseEnter={() => onHoverStation(station.id)}
                    onMouseLeave={() => onHoverStation(null)}
                  >
                    <div className="bb-hub-row-info">
                      <div className="bb-hub-row-name">
                        <i className={`bb-dot ${offline ? 'is-down' : 'is-up'}`} />
                        <strong>{displayStationName(station, privacyMode, idx)}</strong>
                      </div>
                      {carrierProf.carriers.length > 0 && (
                        <div className="bb-tri-chips bb-mono">
                          {carrierProf.carriers.map((c) => (
                            <span
                              key={c.code}
                              className={`bb-tri-chip ${c.premium ? 'is-premium' : ''}`}
                              style={{ '--chip-color': c.color } as React.CSSProperties}
                            >
                              <em>{c.shortPrefix}</em>
                              <b>{/^(unknown|回程未知)$/i.test(c.routeType.trim()) ? '未知' : c.routeType}</b>
                            </span>
                          ))}
                        </div>
                      )}
                      <UnlockMicroBadges unlocks={station.server?.unlocks} compact />
                      <div className="bb-hub-row-meta bb-mono">
                        <span>{station.pingMs !== undefined ? `${station.pingMs} ms` : '直连/落地'}</span>
                        <span>·</span>
                        <span>{formatSpeedCompact(station.uploadSpeed + station.downloadSpeed)}</span>
                        {station.cpuPct !== undefined && <><span>·</span><span>CPU {Math.round(station.cpuPct)}%</span></>}
                      </div>
                    </div>
                    <div className="bb-hub-row-actions">
                      <button
                        type="button"
                        className={`bb-tiny-btn ${fromId === station.id ? 'is-active' : ''}`}
                        title="设为起点"
                        onClick={() => onSetFrom(station.id)}
                      >
                        起
                      </button>
                      <button
                        type="button"
                        className={`bb-tiny-btn ${toId === station.id ? 'is-active' : ''}`}
                        title="设为终点"
                        onClick={() => onSetTo(station.id)}
                      >
                        终
                      </button>
                      <button
                        type="button"
                        className={`bb-tiny-btn ${isCut ? 'is-restore' : 'is-danger'}`}
                        title={isCut ? '恢复模拟节点' : '模拟切断此节点'}
                        onClick={() => onToggleCut(station.id)}
                      >
                        {isCut ? <RotateCcw size={11} /> : <Scissors size={11} />}
                      </button>
                      {station.serverIndex !== null && (
                        <button
                          type="button"
                          className="bb-tiny-btn"
                          title="查看服务器详情"
                          onClick={() => openServerDetail(station.serverIndex!)}
                        >
                          <ExternalLink size={11} />
                        </button>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
