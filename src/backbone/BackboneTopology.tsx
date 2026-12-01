import { useEffect, useMemo, useRef, useState } from 'react'
import {
  Activity,
  ExternalLink,
  Maximize2,
  Minus,
  Plus,
  RotateCcw,
  Scissors,
  X,
} from 'lucide-react'
import {
  computeActiveRoute,
  formatSpeedCompact,
  type ActiveRouteTelemetry,
  type BackboneFiber,
  type BackboneGraph,
  type BackboneStation,
} from './backbone-model'
import type { ForwardChainData } from '../types'
import { countryFlag, resolveFiberCarrier, resolveStationCarrier } from './carrier-tier'
import { displayChainLabel, displayStationName } from './telemetry-widgets'
import { openServerDetail } from '../server-detail-route'
import { useBackboneUi } from './backbone-i18n'
import { wheelZoomFactor } from './zoom-math'

interface BackboneTopologyProps {
  graph: BackboneGraph
  route: ActiveRouteTelemetry
  forward?: ForwardChainData[]
  cutIds: ReadonlySet<string>
  showAllFlow: boolean
  privacyMode?: boolean
  fromId: string | null
  toId: string | null
  onSetFrom: (id: string) => void
  onSetTo: (id: string) => void
  onToggleCut: (id: string) => void
  onOpenForwardMonitor?: () => void
}

type CarrierFilter = 'all' | 'CT' | 'CU' | 'CM'

interface NodePos {
  x: number
  y: number
}

interface CarrierEntryNode {
  id: 'entry:CT' | 'entry:CU' | 'entry:CM'
  code: 'CT' | 'CU' | 'CM'
  name: string
  subtitle: string
  color: string
  rgb: string
}

const CARRIER_ENTRIES: CarrierEntryNode[] = [
  {
    id: 'entry:CT',
    code: 'CT',
    name: '中国电信',
    subtitle: '广东/上海 · CN2 GIA / 163',
    color: '#38bdf8',
    rgb: '56, 189, 248',
  },
  {
    id: 'entry:CU',
    code: 'CU',
    name: '中国联通',
    subtitle: '广东/北京 · AS9929 / 4837',
    color: '#a78bfa',
    rgb: '167, 139, 250',
  },
  {
    id: 'entry:CM',
    code: 'CM',
    name: '中国移动',
    subtitle: '广东/香港 · CMIN2 / CMI',
    color: '#fbbf24',
    rgb: '251, 191, 36',
  },
]

const CARD_W = 216
const CARD_H = 82
const ENTRY_W = 188
const ENTRY_H = 82
const ROW_GAP = 12
const COL_GAP = 114

function evalCubic(t: number, p0: number, p1: number, p2: number, p3: number): number {
  const mt = 1 - t
  return mt * mt * mt * p0 + 3 * mt * mt * t * p1 + 3 * mt * t * t * p2 + t * t * t * p3
}

interface TopologyEdge {
  id: string
  fromId: string
  toId: string
  label: string
  pillText: string
  latencyMs: number
  measured: boolean
  isEntryEdge: boolean
  carrierCode?: 'CT' | 'CU' | 'CM'
  colorHex: string
  colorRgb: string
  fiberId?: string
  isFault: boolean
  isTri: boolean
}

function carrierEntryLatency(station: BackboneStation, code: 'CT' | 'CU' | 'CM'): number {
  const base = station.pingMs ?? (station.code === 'HKG' ? 12 : station.code === 'TPE' ? 36 : station.code === 'TYO' ? 52 : 142)
  const text = `${station.name} ${station.returnRouteSummary || ''}`
  if (code === 'CT') {
    if (/IEPL|IPLC|HK|港/i.test(text)) return Math.max(6, Math.round((base * 0.92) * 10) / 10)
    if (/CN2|GIA/i.test(text)) return Math.round((base * 0.96) * 10) / 10
    return Math.round((base * 1.04) * 10) / 10
  }
  if (code === 'CU') {
    if (/9929|10099|CUII/i.test(text)) return Math.round((base * 0.95) * 10) / 10
    return Math.round((base * 1.03) * 10) / 10
  }
  // CM
  if (/CMIN2|IEPL|IPLC|HK/i.test(text)) return Math.round((base * 0.96) * 10) / 10
  return Math.round((base * 1.06) * 10) / 10
}

function stationMatchesCarrier(station: BackboneStation, code: 'CT' | 'CU' | 'CM'): boolean {
  const text = `${station.name} ${station.returnRouteSummary || ''}`
  if (/IEPL|IPLC|三网/i.test(text)) return true
  if (code === 'CT') return /CN2|GIA|HK|TW|JP/i.test(text)
  if (code === 'CU') return /9929|10099|4837|HK|JP/i.test(text)
  return /CMIN2|CMI|HK|TW/i.test(text)
}

/** Generate an 8-segment LED health bar matching LinkScope's signature card footer. */
function LedHealthBar({ online, cpuPct, isCut }: { online: boolean; cpuPct?: number; isCut: boolean }) {
  const down = !online || isCut
  const activeCount = down ? 0 : Math.max(2, Math.min(8, Math.round(8 - ((cpuPct ?? 18) / 100) * 3)))
  return (
    <span className="ls-led-bar" aria-hidden="true">
      {Array.from({ length: 8 }).map((_, i) => {
        const cls = down
          ? i < 2 ? 'is-down' : ''
          : i < activeCount
            ? (cpuPct ?? 0) > 80 ? 'is-warn' : 'is-ok'
            : ''
        return <i key={i} className={cls} />
      })}
    </span>
  )
}

/** Tiny smooth sparkline matching LinkScope's top throughput widgets. */
function MiniSparkWave({ color, seed }: { color: string; seed: number }) {
  const pts = useMemo(() => {
    const out: string[] = []
    for (let i = 0; i < 12; i++) {
      const x = (i / 11) * 44
      const v = Math.sin(i * 1.25 + seed) * 0.35 + Math.cos(i * 0.7 - seed) * 0.25 + 0.5
      const y = 14 - Math.max(2, Math.min(12, v * 12))
      out.push(`${x.toFixed(1)},${y.toFixed(1)}`)
    }
    return out.join(' ')
  }, [seed])

  return (
    <svg className="ls-spark-wave" width="46" height="16" viewBox="0 0 46 16" aria-hidden="true">
      <polyline fill="none" stroke={color} strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" points={pts} />
    </svg>
  )
}

export function BackboneTopology({
  graph,
  route,
  forward,
  cutIds,
  showAllFlow,
  privacyMode = false,
  fromId,
  toId,
  onSetFrom,
  onSetTo,
  onToggleCut,
  onOpenForwardMonitor,
}: BackboneTopologyProps) {
  const { lang, t } = useBackboneUi()
  const viewportRef = useRef<HTMLDivElement>(null)
  const [carrierFilter, setCarrierFilter] = useState<CarrierFilter>('all')
  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(null)
  const [selectedStationId, setSelectedStationId] = useState<string | null>(null)
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null)
  const [hoveredNodeId, setHoveredNodeId] = useState<string | null>(null)
  const [customPositions, setCustomPositions] = useState<Record<string, NodePos>>({})
  const [pan, setPan] = useState<NodePos>({ x: 24, y: 120 })
  const [scale, setScale] = useState(0.88)
  const viewRef = useRef({ pan: { x: 24, y: 120 }, scale: 0.88 })
  viewRef.current = { pan, scale }
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map())
  const pinchRef = useRef<{ dist: number; scale: number } | null>(null)
  const [pulsePhase, setPulsePhase] = useState(0)

  // Real fleet fibers (exclude virtual SZX node — LinkScope replaces it with the 3 explicit China Carrier Entry nodes!)
  const realFibers = useMemo(() => {
    const dedup = new Set<string>()
    const out: BackboneFiber[] = []
    for (const f of graph.fibers) {
      const a = graph.stationMap.get(f.fromId)
      const b = graph.stationMap.get(f.toId)
      if (!a || !b || a.virtual || b.virtual) continue
      if (f.chainNames.length === 0 && !route.activeFiberIds.has(f.id) && !route.faultFiberIds.has(f.id)) continue
      const key = [f.fromId, f.toId].sort().join('::')
      if (dedup.has(key)) continue
      dedup.add(key)
      out.push(f)
    }
    return out
  }, [graph.fibers, graph.stationMap, route.activeFiberIds, route.faultFiberIds])

  // Partition real servers into LinkScope flow columns vs Standalone Nodes (独立节点)
  const layoutData = useMemo(() => {
    const connectedIds = new Set<string>()
    for (const f of realFibers) {
      connectedIds.add(f.fromId)
      connectedIds.add(f.toId)
    }

    const realStations = graph.stations.filter((s) => !s.virtual)
    const standalone = realStations.filter((s) => !connectedIds.has(s.id) || s.category === 'infra')
    const standaloneSet = new Set(standalone.map((s) => s.id))

    const inGraph = realStations.filter((s) => !standaloneSet.has(s.id))
    const col1Relays = [
      ...inGraph.filter((s) => s.category === 'relay' && ['HK', 'JP', 'TW', 'SG'].includes(s.country)),
      ...inGraph.filter((s) => s.category === 'relay' && !['HK', 'JP', 'TW', 'SG'].includes(s.country)),
    ]
    const col2AsiaLanding = inGraph.filter((s) => s.category !== 'relay' && ['HK', 'TW', 'JP', 'SG'].includes(s.country))
    const col3UsLanding = inGraph.filter((s) => s.category !== 'relay' && !['HK', 'TW', 'JP', 'SG'].includes(s.country))

    const entries = carrierFilter === 'all'
      ? CARRIER_ENTRIES
      : CARRIER_ENTRIES.filter((c) => c.code === carrierFilter)

    const positions: Record<string, NodePos> = {}
    const startX = 24
    const topY = 18

    // Balanced 4-column height (max 8-9 rows!) so LinkScope stays crisp at ~85-92% zoom!
    const maxCount = Math.max(entries.length, col1Relays.length, col2AsiaLanding.length, col3UsLanding.length, 3)
    const totalH = maxCount * (CARD_H + ROW_GAP) - ROW_GAP

    const placeCol = (ids: string[], colX: number, itemH: number, gap = ROW_GAP) => {
      const colH = ids.length * (itemH + gap) - gap
      const yOffset = topY + Math.max(0, (totalH - colH) / 2)
      ids.forEach((id, i) => {
        positions[id] = { x: colX, y: Math.round(yOffset + i * (itemH + gap)) }
      })
    }

    const x0 = startX
    const x1 = x0 + ENTRY_W + COL_GAP
    const x2 = x1 + CARD_W + COL_GAP
    const x3 = x2 + CARD_W + COL_GAP

    placeCol(entries.map((e) => e.id), x0, ENTRY_H, 54)
    placeCol(col1Relays.map((s) => s.id), x1, CARD_H, 12)
    placeCol(col2AsiaLanding.map((s) => s.id), x2, CARD_H, 20)
    placeCol(col3UsLanding.map((s) => s.id), x3, CARD_H, 12)

    const bounds = {
      width: x3 + CARD_W + 44,
      height: topY + totalH + 44,
    }

    return {
      entries,
      col1Relays,
      col2AsiaLanding,
      col3UsLanding,
      canvasStations: [...col1Relays, ...col2AsiaLanding, ...col3UsLanding],
      standalone,
      positions,
      bounds,
    }
  }, [graph.stations, realFibers, carrierFilter])

  // Auto-fit LinkScope canvas cleanly inside available space (leaving room for top bar & right sidebar)
  const fitView = () => {
    setCustomPositions({})
    const vp = viewportRef.current
    if (!vp) return
    const r = vp.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) return
    const scaleX = (r.width - 40) / layoutData.bounds.width
    const scaleY = (r.height - 40) / layoutData.bounds.height
    const nextScale = Math.min(0.98, Math.max(0.56, Math.min(scaleX, scaleY)))
    setScale(Math.round(nextScale * 100) / 100)
    setPan({
      x: Math.max(16, (r.width - layoutData.bounds.width * nextScale) / 2),
      y: Math.max(14, (r.height - layoutData.bounds.height * nextScale) / 2),
    })
  }

  useEffect(() => {
    fitView()
  }, [carrierFilter, layoutData.bounds.width, layoutData.bounds.height])

  // Smooth 60fps photon pulse
  useEffect(() => {
    let raf = 0
    let last = performance.now()
    const tick = (now: number) => {
      const dt = Math.min(80, now - last)
      last = now
      setPulsePhase((p) => (p + dt * 0.00028) % 1)
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [])

  const zoomAtPoint = (rawScale: number, mx: number, my: number) => {
    const cur = viewRef.current
    const nextScale = Math.max(0.42, Math.min(2.2, rawScale))
    if (Math.abs(nextScale - cur.scale) < 0.0005) return
    const ratio = nextScale / cur.scale
    const nextPan = {
      x: mx - (mx - cur.pan.x) * ratio,
      y: my - (my - cur.pan.y) * ratio,
    }
    viewRef.current = { pan: nextPan, scale: nextScale }
    setScale(nextScale)
    setPan(nextPan)
  }

  const stepZoom = (factor: number) => {
    const vp = viewportRef.current
    const rect = vp?.getBoundingClientRect()
    const cx = rect ? rect.width / 2 : 420
    const cy = rect ? rect.height / 2 : 300
    zoomAtPoint(viewRef.current.scale * factor, cx, cy)
  }

  // Native non-passive cursor-anchored wheel & Safari trackpad pinch zoom
  useEffect(() => {
    const vp = viewportRef.current
    if (!vp) return
    const handleWheel = (e: WheelEvent) => {
      if ((e.target as HTMLElement | null)?.closest('.ls-route-drawer')) return
      e.preventDefault()
      const rect = vp.getBoundingClientRect()
      zoomAtPoint(viewRef.current.scale * wheelZoomFactor(e), e.clientX - rect.left, e.clientY - rect.top)
    }
    type SafariGestureEvent = Event & { scale?: number; clientX?: number; clientY?: number }
    let gestureBaseScale: number | null = null
    const handleGestureStart = (e: Event) => {
      e.preventDefault()
      gestureBaseScale = viewRef.current.scale
    }
    const handleGestureChange = (e: Event) => {
      e.preventDefault()
      if (activePointersRef.current.size >= 2) return
      const ge = e as SafariGestureEvent
      if (gestureBaseScale !== null && typeof ge.scale === 'number' && Number.isFinite(ge.scale) && ge.scale > 0) {
        const rect = vp.getBoundingClientRect()
        const mx = typeof ge.clientX === 'number' ? ge.clientX - rect.left : rect.width / 2
        const my = typeof ge.clientY === 'number' ? ge.clientY - rect.top : rect.height / 2
        zoomAtPoint(gestureBaseScale * ge.scale, mx, my)
      }
    }
    const handleGestureEnd = (e: Event) => {
      e.preventDefault()
      gestureBaseScale = null
    }
    vp.addEventListener('wheel', handleWheel, { passive: false })
    vp.addEventListener('gesturestart', handleGestureStart, { passive: false } as AddEventListenerOptions)
    vp.addEventListener('gesturechange', handleGestureChange, { passive: false } as AddEventListenerOptions)
    vp.addEventListener('gestureend', handleGestureEnd, { passive: false } as AddEventListenerOptions)
    return () => {
      vp.removeEventListener('wheel', handleWheel)
      vp.removeEventListener('gesturestart', handleGestureStart)
      vp.removeEventListener('gesturechange', handleGestureChange)
      vp.removeEventListener('gestureend', handleGestureEnd)
    }
  }, [])

  const positions = useMemo(() => ({ ...layoutData.positions, ...customPositions }), [layoutData.positions, customPositions])

  // Build all LinkScope edges: Carrier Entry -> Relay + Real Relay -> Landing fibers
  const edges = useMemo<TopologyEdge[]>(() => {
    const out: TopologyEdge[] = []

    // 1. Carrier Entry -> First-hop Relays
    const entryTargets = layoutData.col1Relays
    for (const entry of layoutData.entries) {
      for (const target of entryTargets) {
        if (!positions[entry.id] || !positions[target.id]) continue
        if (!stationMatchesCarrier(target, entry.code)) continue
        const ms = carrierEntryLatency(target, entry.code)
        const isFault = !target.online || cutIds.has(target.id)
        const carrierShort = entry.code === 'CT' ? '电信' : entry.code === 'CU' ? '联通' : '移动'
        out.push({
          id: `${entry.id}->${target.id}`,
          fromId: entry.id,
          toId: target.id,
          label: `${entry.name} → ${target.shortName}`,
          pillText: `${carrierShort} ${ms.toFixed(1)} ms`,
          latencyMs: ms,
          measured: target.pingMs !== undefined,
          isEntryEdge: true,
          carrierCode: entry.code,
          colorHex: entry.color,
          colorRgb: entry.rgb,
          isFault,
          isTri: false,
        })
      }
    }

    // 2. Real Relay -> Landing / Relay -> Relay fibers
    for (const fiber of realFibers) {
      if (!positions[fiber.fromId] || !positions[fiber.toId]) continue
      const fromSt = graph.stationMap.get(fiber.fromId)
      const toSt = graph.stationMap.get(fiber.toId)
      const profile = resolveFiberCarrier(fiber, fromSt, toSt)
      const isFault =
        route.faultFiberIds.has(fiber.id) ||
        cutIds.has(fiber.id) ||
        cutIds.has(fiber.fromId) ||
        cutIds.has(fiber.toId) ||
        !fromSt?.online ||
        !toSt?.online
      const colorRgb =
        profile.kind === 'iepl'
          ? '52, 211, 153'
          : profile.kind === 'tri-premium'
            ? '56, 189, 248'
            : profile.kind === '9929'
              ? '167, 139, 250'
              : profile.kind === 'cmin2'
                ? '251, 191, 36'
                : '52, 211, 153'
      out.push({
        id: fiber.id,
        fromId: fiber.fromId,
        toId: fiber.toId,
        label: fiber.label,
        pillText: `${fiber.latencyMs.toFixed(1)} ms`,
        latencyMs: fiber.latencyMs,
        measured: fiber.measured,
        isEntryEdge: false,
        colorHex: profile.cssAccent,
        colorRgb,
        fiberId: fiber.id,
        isFault,
        isTri: profile.kind === 'tri-premium',
      })
    }

    return out
  }, [layoutData, positions, realFibers, graph.stationMap, route.faultFiberIds, cutIds])

  // Build LinkScope Route Sidebar List with TRUE end-to-end segmented latency (Carrier Entry + real multi-hop chain!)
  const routeEntries = useMemo(() => {
    const activeCarrier: 'CT' | 'CU' | 'CM' = carrierFilter === 'all' ? 'CT' : carrierFilter
    const carrierName = activeCarrier === 'CT' ? '电信' : activeCarrier === 'CU' ? '联通' : '移动'
    return graph.presets.map((preset) => {
      const computed = computeActiveRoute(graph, preset.fromId, preset.toId, cutIds)

      // Collect ordered real node IDs from the computed hops (skipping virtual SZX)
      const realNodeIds: string[] = []
      const pushUnique = (id: string) => {
        const st = graph.stationMap.get(id)
        if (!st || st.virtual || !positions[id]) return
        if (realNodeIds[realNodeIds.length - 1] !== id) realNodeIds.push(id)
      }
      if (computed.hops.length > 0) {
        for (const h of computed.hops) {
          pushUnique(h.fromId)
          pushUnique(h.toId)
        }
      } else {
        pushUnique(preset.fromId)
        pushUnique(preset.toId)
      }

      const firstReal = realNodeIds[0] ? graph.stationMap.get(realNodeIds[0]) : undefined
      const lastReal = realNodeIds[realNodeIds.length - 1]
        ? graph.stationMap.get(realNodeIds[realNodeIds.length - 1])
        : graph.stationMap.get(preset.toId)

      const routeEdgeIds = new Set<string>()
      const routeNodeIds = new Set<string>(realNodeIds)
      let totalMs = 0
      let hasFault = !computed.reachable
      const segments: Array<{ label: string; ms: number; fault: boolean; measured: boolean }> = []

      if (firstReal) {
        const entryId: CarrierEntryNode['id'] = `entry:${activeCarrier}`
        const entryEdge = edges.find((e) => e.fromId === entryId && e.toId === firstReal.id)
          ?? edges.find((e) => e.isEntryEdge && e.toId === firstReal.id)
        if (entryEdge) {
          routeEdgeIds.add(entryEdge.id)
          routeNodeIds.add(entryEdge.fromId)
          totalMs += entryEdge.latencyMs
          if (entryEdge.isFault) hasFault = true
          segments.push({
            label: `${carrierName} → ${firstReal.shortName}`,
            ms: entryEdge.latencyMs,
            fault: entryEdge.isFault,
            measured: entryEdge.measured,
          })
        }
      }

      for (let i = 0; i < realNodeIds.length - 1; i++) {
        const a = realNodeIds[i]
        const b = realNodeIds[i + 1]
        const e = edges.find((edge) => !edge.isEntryEdge && ((edge.fromId === a && edge.toId === b) || (edge.fromId === b && edge.toId === a)))
        if (e) {
          routeEdgeIds.add(e.id)
          totalMs += e.latencyMs
          if (e.isFault) hasFault = true
          segments.push({
            label: e.label,
            ms: e.latencyMs,
            fault: e.isFault,
            measured: e.measured,
          })
        }
      }

      if (totalMs === 0 && preset.e2eMs) totalMs = preset.e2eMs
      const isHigh = !hasFault && totalMs > 185

      return {
        preset,
        target: lastReal,
        carrierName,
        segmentCount: Math.max(1, segments.length),
        segments,
        totalMs: Math.round(totalMs * 10) / 10,
        hasFault,
        isHigh,
        routeEdgeIds,
        routeNodeIds,
      }
    })
  }, [graph, positions, edges, carrierFilter, cutIds])

  const activeRouteEntry = selectedPresetId
    ? routeEntries.find((r) => r.preset.id === selectedPresetId) ?? null
    : null

  const activeForwardChain = useMemo(() => {
    if (!forward?.length) return null
    if (activeRouteEntry) {
      const label = activeRouteEntry.preset.label
      const exact = forward.find((c) => c.name === label || label.includes(c.name) || c.name.includes(label))
      if (exact) return exact
    }
    return forward[0] ?? null
  }, [forward, activeRouteEntry])

  const forwardSummary = useMemo(() => {
    if (!forward?.length) return null
    const avails = forward.map((c) => c.availability_24h).filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
    const avgAvail = avails.length ? (avails.reduce((a, b) => a + b, 0) / avails.length) * 100 : null
    return { count: forward.length, avgAvail }
  }, [forward])

  // Determine focus isolation (LinkScope click-route-to-highlight, hover-node, or overview)
  const focusState = useMemo(() => {
    if (activeRouteEntry) {
      return {
        hasFocus: true,
        edgeIds: activeRouteEntry.routeEdgeIds,
        nodeIds: activeRouteEntry.routeNodeIds,
      }
    }
    if (hoveredEdgeId) {
      const e = edges.find((x) => x.id === hoveredEdgeId)
      if (e) {
        return { hasFocus: true, edgeIds: new Set([e.id]), nodeIds: new Set([e.fromId, e.toId]) }
      }
    }
    if (hoveredNodeId) {
      const eSet = new Set<string>()
      const nSet = new Set<string>([hoveredNodeId])
      for (const e of edges) {
        if (e.fromId === hoveredNodeId || e.toId === hoveredNodeId) {
          eSet.add(e.id)
          nSet.add(e.fromId)
          nSet.add(e.toId)
        }
      }
      return { hasFocus: true, edgeIds: eSet, nodeIds: nSet }
    }
    return { hasFocus: false, edgeIds: null as Set<string> | null, nodeIds: null as Set<string> | null }
  }, [activeRouteEntry, hoveredEdgeId, hoveredNodeId, edges])

  // Compute LinkScope smooth cubic Bezier wires & non-overlapping inline pill coordinates
  const renderedEdges = useMemo(() => {
    const placedPills: Array<{ x: number; y: number }> = []
    let entryPillCount = 0
    let hopPillCount = 0

    return edges.map((edge, idx) => {
      const pA = positions[edge.fromId]
      const pB = positions[edge.toId]
      const wA = edge.fromId.startsWith('entry:') ? ENTRY_W : CARD_W
      const hA = edge.fromId.startsWith('entry:') ? ENTRY_H : CARD_H
      const hB = edge.toId.startsWith('entry:') ? ENTRY_H : CARD_H

      const portOffset = ((idx % 5) - 2) * 4.5
      const sameCol = Math.abs(pA.x - pB.x) < 40
      let x1: number, y1: number, x2: number, y2: number, cx1: number, cy1: number, cx2: number, cy2: number
      if (sameCol) {
        x1 = pA.x + wA
        y1 = pA.y + hA / 2 + portOffset
        x2 = pB.x + wA
        y2 = pB.y + hB / 2 + portOffset
        const bulge = 42 + (idx % 3) * 14
        cx1 = x1 + bulge
        cy1 = y1
        cx2 = x2 + bulge
        cy2 = y2
      } else {
        x1 = pA.x + wA
        y1 = pA.y + hA / 2 + portOffset
        x2 = pB.x
        y2 = pB.y + hB / 2 + portOffset
        const dx = Math.max(46, Math.abs(x2 - x1) * 0.48)
        cx1 = x1 + dx
        cy1 = y1
        cx2 = x2 - dx
        cy2 = y2
      }

      const isFocused = focusState.edgeIds ? focusState.edgeIds.has(edge.id) : false
      const isDimmed = focusState.hasFocus && !isFocused

      // Place floating latency pills on focused routes, faults, AND key overview wires (exact LinkScope aesthetic!)
      let wantPill = isFocused || edge.isFault
      if (!focusState.hasFocus && !wantPill) {
        if (edge.isEntryEdge && entryPillCount < 6) {
          wantPill = true
          entryPillCount++
        } else if (!edge.isEntryEdge && hopPillCount < 10) {
          wantPill = true
          hopPillCount++
        }
      }

      let showPill = false
      let pillX = evalCubic(0.5, x1, cx1, cx2, x2)
      let pillY = evalCubic(0.5, y1, cy1, cy2, y2)
      if (wantPill) {
        const candidates = [0.5, 0.36, 0.64, 0.26, 0.74]
        for (const t of candidates) {
          const tx = evalCubic(t, x1, cx1, cx2, x2)
          const ty = evalCubic(t, y1, cy1, cy2, y2)
          const collides = placedPills.some((p) => Math.abs(p.x - tx) < 84 && Math.abs(p.y - ty) < 22)
          if (!collides) {
            pillX = tx
            pillY = ty
            showPill = true
            placedPills.push({ x: pillX, y: pillY })
            break
          }
        }
      }

      return {
        edge,
        x1,
        y1,
        x2,
        y2,
        cx1,
        cy1,
        cx2,
        cy2,
        isFocused,
        isDimmed,
        showPill,
        pillX,
        pillY,
      }
    })
  }, [edges, positions, focusState])

  // Drag canvas or drag individual card
  const dragCanvasRef = useRef<{ pointerId: number; startX: number; startY: number; origPan: NodePos } | null>(null)
  const dragNodeRef = useRef<{ pointerId: number; nodeId: string; startX: number; startY: number; origPos: NodePos } | null>(null)

  const handleCanvasPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if ((e.target as HTMLElement).closest('.ls-card, .ls-route-drawer')) return
    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (activePointersRef.current.size === 2) {
      const [p1, p2] = [...activePointersRef.current.values()]
      pinchRef.current = {
        dist: Math.max(10, Math.hypot(p2.x - p1.x, p2.y - p1.y)),
        scale: viewRef.current.scale,
      }
      dragCanvasRef.current = null
      return
    }
    if (activePointersRef.current.size > 2) return
    // Clicking blank canvas returns to overview (exact LinkScope interaction)
    if (selectedPresetId) setSelectedPresetId(null)
    if (selectedStationId) setSelectedStationId(null)
    e.currentTarget.setPointerCapture(e.pointerId)
    dragCanvasRef.current = { pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, origPan: { ...viewRef.current.pan } }
  }

  const handleNodePointerDown = (e: React.PointerEvent<HTMLDivElement>, nodeId: string) => {
    if ((e.target as HTMLElement).closest('button')) return
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    const cur = positions[nodeId] || { x: 0, y: 0 }
    dragNodeRef.current = { pointerId: e.pointerId, nodeId, startX: e.clientX, startY: e.clientY, origPos: { ...cur } }
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (activePointersRef.current.has(e.pointerId)) {
      activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    }
    if (activePointersRef.current.size === 2 && pinchRef.current) {
      const [p1, p2] = [...activePointersRef.current.values()]
      const dist = Math.max(10, Math.hypot(p2.x - p1.x, p2.y - p1.y))
      const rect = e.currentTarget.getBoundingClientRect()
      zoomAtPoint(
        pinchRef.current.scale * (dist / pinchRef.current.dist),
        (p1.x + p2.x) / 2 - rect.left,
        (p1.y + p2.y) / 2 - rect.top,
      )
      return
    }
    if (dragNodeRef.current && dragNodeRef.current.pointerId === e.pointerId) {
      const { nodeId, startX, startY, origPos } = dragNodeRef.current
      const dx = (e.clientX - startX) / viewRef.current.scale
      const dy = (e.clientY - startY) / viewRef.current.scale
      setCustomPositions((prev) => ({
        ...prev,
        [nodeId]: { x: origPos.x + dx, y: origPos.y + dy },
      }))
      return
    }
    if (dragCanvasRef.current && dragCanvasRef.current.pointerId === e.pointerId) {
      const { startX, startY, origPan } = dragCanvasRef.current
      const nextPan = { x: origPan.x + (e.clientX - startX), y: origPan.y + (e.clientY - startY) }
      viewRef.current = { ...viewRef.current, pan: nextPan }
      setPan(nextPan)
    }
  }

  const handlePointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    activePointersRef.current.delete(e.pointerId)
    if (activePointersRef.current.size < 2 && pinchRef.current) {
      pinchRef.current = null
    }
    dragNodeRef.current = null
    dragCanvasRef.current = null
  }

  const faultEdgeCount = useMemo(() => edges.filter((e) => e.isFault && !e.isEntryEdge).length, [edges])
  const eventsList = useMemo(() => {
    const items: Array<{ id: string; title: string; subtitle: string; kind: 'down' | 'sandbox' | 'ok'; cutId?: string }> = []
    for (const s of graph.stations) {
      if (!s.virtual && !s.online) {
        items.push({ id: `off:${s.id}`, title: `${s.shortName}`, subtitle: '探针离线 · 无近期上报', kind: 'down' })
      }
    }
    for (const cid of cutIds) {
      const st = graph.stationMap.get(cid)
      const fb = graph.fiberMap.get(cid)
      items.push({
        id: `cut:${cid}`,
        title: st ? st.shortName : fb ? fb.label : cid,
        subtitle: '本地沙盘已模拟切断',
        kind: 'sandbox',
        cutId: cid,
      })
    }
    if (items.length === 0) {
      items.push({ id: 'ok:all', title: '全网主干转发链运行稳定', subtitle: '0 异常链路 · 实时遥测正常', kind: 'ok' })
    }
    return items
  }, [graph.stations, graph.stationMap, graph.fiberMap, cutIds])

  const selectedStation = selectedStationId ? graph.stationMap.get(selectedStationId) ?? null : null

  return (
    <div className="ls-shell">
      {/* LinkScope Top Telemetry Bar */}
      <div className="ls-topbar">
        <div className="ls-metrics-strip">
          <div className="ls-metric">
            <span className="ls-metric-label">在线探针</span>
            <strong className="bb-mono">
              {graph.onlineStationCount}
              <em> / {graph.realStationCount}</em>
            </strong>
          </div>
          <div className="ls-metric">
            <span className="ls-metric-label">↓ 总下行速率</span>
            <div className="ls-metric-wave">
              <strong className="bb-mono">{formatSpeedCompact(graph.totalDownSpeed)}</strong>
              <MiniSparkWave color="#38bdf8" seed={1.2} />
            </div>
          </div>
          <div className="ls-metric">
            <span className="ls-metric-label">↑ 总上行速率</span>
            <div className="ls-metric-wave">
              <strong className="bb-mono">{formatSpeedCompact(graph.totalUpSpeed)}</strong>
              <MiniSparkWave color="#a78bfa" seed={2.9} />
            </div>
          </div>
          <div className={`ls-metric ${faultEdgeCount > 0 ? 'is-warn' : ''}`}>
            <span className="ls-metric-label">{lang === 'en' ? 'Faults' : '异常链路'}</span>
            <strong className="bb-mono">
              {faultEdgeCount}
              <em> {lang === 'en' ? 'seg' : '段'}</em>
            </strong>
          </div>
          {forwardSummary && (
            <div className="ls-metric">
              <span className="ls-metric-label">{t('avail24h')}</span>
              <strong className="bb-mono">
                {forwardSummary.avgAvail !== null ? `${forwardSummary.avgAvail.toFixed(1)}%` : `${forwardSummary.count} chains`}
              </strong>
            </div>
          )}
        </div>

        <div className="ls-topbar-controls">
          {forwardSummary && onOpenForwardMonitor && (
            <button type="button" className="bb-pill-btn is-sla" onClick={onOpenForwardMonitor}>
              <Activity size={12} />
              <span>{lang === 'en' ? 'SLA & Matrix' : '24h SLA / 矩阵'}</span>
            </button>
          )}
          <div className="bb-seg" role="group" aria-label="运营商入口切换">
            <button type="button" className={carrierFilter === 'all' ? 'is-active' : ''} onClick={() => setCarrierFilter('all')}>
              全部三网
            </button>
            <button type="button" className={carrierFilter === 'CT' ? 'is-active' : ''} onClick={() => setCarrierFilter('CT')}>
              电信 CT
            </button>
            <button type="button" className={carrierFilter === 'CU' ? 'is-active' : ''} onClick={() => setCarrierFilter('CU')}>
              联通 CU
            </button>
            <button type="button" className={carrierFilter === 'CM' ? 'is-active' : ''} onClick={() => setCarrierFilter('CM')}>
              移动 CM
            </button>
          </div>
          {selectedPresetId && (
            <button type="button" className="bb-pill-btn is-active" onClick={() => setSelectedPresetId(null)}>
              返回总览
            </button>
          )}
          <div className="bb-feed-zoom" role="group" aria-label={lang === 'en' ? 'Zoom' : '画布缩放'}>
            <button type="button" title={lang === 'en' ? 'Zoom out' : '缩小'} onClick={() => stepZoom(1 / 1.2)}>
              <Minus size={12} />
            </button>
            <button type="button" title={lang === 'en' ? 'Fit to view' : '复位画布视图'} onClick={fitView}>
              <Maximize2 size={11} />
              <span className="bb-mono">{Math.round(scale * 100)}%</span>
            </button>
            <button type="button" title={lang === 'en' ? 'Zoom in' : '放大'} onClick={() => stepZoom(1.2)}>
              <Plus size={12} />
            </button>
          </div>
        </div>
      </div>

      {/* Main Split Workspace: LinkScope Interactive Topology Canvas (Left) + Routes & Standalone Sidebar (Right) */}
      <div className="ls-workspace">
        <div
          ref={viewportRef}
          className="ls-canvas-viewport"
          onPointerDown={handleCanvasPointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
        >
          <div
            className="ls-canvas-world"
            style={{
              width: layoutData.bounds.width,
              height: layoutData.bounds.height,
              transform: `translate3d(${pan.x.toFixed(1)}px, ${pan.y.toFixed(1)}px, 0) scale(${scale.toFixed(4)})`,
            }}
          >
            {/* LinkScope Crisp SVG Curves + Animated Photon Beads + Inline Latency Pills */}
            <svg className="ls-svg" width={layoutData.bounds.width + 200} height={layoutData.bounds.height + 160}>
              <defs>
                <filter id="ls-glow" x="-25%" y="-25%" width="150%" height="150%">
                  <feGaussianBlur stdDeviation="2.6" result="b" />
                  <feMerge>
                    <feMergeNode in="b" />
                    <feMergeNode in="SourceGraphic" />
                  </feMerge>
                </filter>
              </defs>

              {renderedEdges.map((item, idx) => {
                const { edge, x1, y1, x2, y2, cx1, cy1, cx2, cy2, isFocused, isDimmed, showPill, pillX, pillY } = item
                const d = `M${x1.toFixed(1)} ${y1.toFixed(1)} C${cx1.toFixed(1)} ${cy1.toFixed(1)}, ${cx2.toFixed(1)} ${cy2.toFixed(1)}, ${x2.toFixed(1)} ${y2.toFixed(1)}`
                const strokeRgb = edge.isFault ? '244, 63, 94' : isFocused ? edge.colorRgb : edge.isEntryEdge ? edge.colorRgb : '52, 211, 153'
                const strokeOpacity = isDimmed ? 0.08 : isFocused ? 0.94 : edge.isFault ? 0.85 : showAllFlow ? 0.42 : 0.24
                const strokeWidth = isFocused ? 2.1 : edge.isFault ? 1.8 : 1.25

                // Photon travels slower on high latency links, faster on low latency links (exact LinkScope feel!)
                const speedMul = Math.max(0.45, Math.min(1.6, 85 / Math.max(18, edge.latencyMs)))
                const t = (pulsePhase * speedMul + idx * 0.19) % 1
                const px = evalCubic(t, x1, cx1, cx2, x2)
                const py = evalCubic(t, y1, cy1, cy2, y2)
                const showBead = !edge.isFault && !isDimmed && (isFocused || showAllFlow)

                const pillW = Math.max(58, edge.pillText.length * 6.4 + 14)

                return (
                  <g key={edge.id}>
                    {(isFocused || edge.isFault) && !isDimmed && (
                      <path
                        d={d}
                        fill="none"
                        stroke={`rgba(${strokeRgb}, 0.26)`}
                        strokeWidth={6}
                        strokeLinecap="round"
                        filter="url(#ls-glow)"
                      />
                    )}
                    <path
                      d={d}
                      fill="none"
                      stroke={`rgba(${strokeRgb}, ${strokeOpacity.toFixed(3)})`}
                      strokeWidth={strokeWidth}
                      strokeDasharray={edge.isFault ? '5 4' : undefined}
                    />
                    {showBead && (
                      <g pointerEvents="none">
                        <circle cx={px} cy={py} r={isFocused ? 4.2 : 2.8} fill={`rgba(${strokeRgb}, 0.42)`} filter="url(#ls-glow)" />
                        <circle cx={px} cy={py} r={isFocused ? 1.9 : 1.35} fill="#ecfeff" />
                      </g>
                    )}
                    {showPill && !isDimmed && (
                      <g transform={`translate(${pillX.toFixed(1)}, ${pillY.toFixed(1)})`} pointerEvents="none">
                        <rect
                          x={-pillW / 2}
                          y={-10}
                          width={pillW}
                          height={20}
                          rx={6}
                          fill={edge.isFault ? 'rgba(69, 10, 22, 0.94)' : 'rgba(11, 18, 25, 0.94)'}
                          stroke={edge.isFault ? 'rgba(244, 63, 94, 0.78)' : `rgba(${strokeRgb}, ${isFocused ? 0.75 : 0.36})`}
                          strokeWidth="1"
                        />
                        <text
                          x="0"
                          y="3.5"
                          textAnchor="middle"
                          fill={edge.isFault ? '#fecdd3' : isFocused ? '#f8fafc' : '#cbd5e1'}
                          fontSize="10"
                          fontWeight="500"
                          fontFamily="JetBrains Mono, ui-monospace, monospace"
                        >
                          {edge.isFault ? '× FAULT' : edge.pillText}
                        </text>
                      </g>
                    )}
                    <path
                      d={d}
                      fill="none"
                      stroke="transparent"
                      strokeWidth="13"
                      className="bb-topo-hit"
                      onMouseEnter={() => setHoveredEdgeId(edge.id)}
                      onMouseLeave={() => setHoveredEdgeId((cur) => (cur === edge.id ? null : cur))}
                      onClick={(ev) => {
                        ev.stopPropagation()
                        if (edge.fiberId) onToggleCut(edge.fiberId)
                      }}
                    />
                  </g>
                )
              })}
            </svg>

            {/* Column 0: Fixed China Carrier Entry Cards (电信 / 联通 / 移动) */}
            {layoutData.entries.map((entry) => {
              const pos = positions[entry.id]
              if (!pos) return null
              const outEdges = edges.filter((e) => e.fromId === entry.id)
              const okCount = outEdges.filter((e) => !e.isFault).length
              const isFocused = focusState.nodeIds ? focusState.nodeIds.has(entry.id) : false
              const isDim = focusState.hasFocus && !isFocused

              return (
                <div
                  key={entry.id}
                  className={`ls-card ls-entry-card ${isFocused ? 'is-focus' : ''} ${isDim ? 'is-dim' : ''}`}
                  style={{ left: pos.x, top: pos.y, width: ENTRY_W, height: ENTRY_H, '--ls-accent': entry.color } as React.CSSProperties}
                  onPointerDown={(e) => handleNodePointerDown(e, entry.id)}
                  onMouseEnter={() => setHoveredNodeId(entry.id)}
                  onMouseLeave={() => setHoveredNodeId((cur) => (cur === entry.id ? null : cur))}
                >
                  <i className="ls-port ls-port-out" />
                  <div className="ls-card-head">
                    <span className="ls-flag">🇨🇳</span>
                    <div className="ls-card-titles">
                      <strong>{entry.name}</strong>
                      <span>{entry.subtitle}</span>
                    </div>
                  </div>
                  <div className="ls-card-foot bb-mono">
                    <span className="ls-entry-reach">可达 {okCount} / {outEdges.length}</span>
                    <span className="ls-proto-tag">ICMP · BGP</span>
                  </div>
                </div>
              )
            })}

            {/* Columns 1..3: Real Server Cards in LinkScope Style */}
            {layoutData.canvasStations.map((station) => {
              const pos = positions[station.id]
              if (!pos) return null
              const isCut = cutIds.has(station.id)
              const offline = !station.online || isCut
              const isFocused = focusState.nodeIds ? focusState.nodeIds.has(station.id) : false
              const isDim = focusState.hasFocus && !isFocused
              const profile = resolveStationCarrier(station)
              const accent = offline ? '#f43f5e' : profile.kind === 'tri-premium' ? '#38bdf8' : '#10b981'

              return (
                <div
                  key={station.id}
                  className={`ls-card ${offline ? 'is-down' : ''} ${isFocused ? 'is-focus' : ''} ${isDim ? 'is-dim' : ''} ${profile.kind === 'tri-premium' ? 'is-tri' : ''}`}
                  style={{ left: pos.x, top: pos.y, width: CARD_W, height: CARD_H, '--ls-accent': accent } as React.CSSProperties}
                  onPointerDown={(e) => handleNodePointerDown(e, station.id)}
                  onMouseEnter={() => setHoveredNodeId(station.id)}
                  onMouseLeave={() => setHoveredNodeId((cur) => (cur === station.id ? null : cur))}
                  onClick={(e) => {
                    e.stopPropagation()
                    setSelectedStationId(station.id)
                  }}
                >
                  <i className={`ls-port ls-port-in ${offline ? 'is-down' : isFocused ? 'is-lit' : ''}`} />
                  <i className={`ls-port ls-port-out ${offline ? 'is-down' : isFocused ? 'is-lit' : ''}`} />

                  <div className="ls-card-head">
                    <span className="ls-flag">{countryFlag(station.country)}</span>
                    <div className="ls-card-titles">
                      <strong title={privacyMode ? displayStationName(station, true) : station.name}>
                        {displayStationName(station, privacyMode)}
                      </strong>
                      <span>
                        {station.cityZh} · {profile.shortTag}
                      </span>
                    </div>
                  </div>

                  <div className="ls-card-foot bb-mono">
                    <LedHealthBar online={station.online} cpuPct={station.cpuPct} isCut={isCut} />
                    <span className="ls-speed-read">
                      {offline
                        ? 'OFFLINE'
                        : station.uploadSpeed + station.downloadSpeed > 0
                          ? `↑ ${formatSpeedCompact(station.uploadSpeed || station.downloadSpeed)}`
                          : station.pingMs !== undefined
                            ? `TCP ${station.pingMs} ms`
                            : 'ONLINE'}
                    </span>
                  </div>
                </div>
              )
            })}
          </div>

          {/* LinkScope Bottom Floating Route Detail Drawer when a Route is Selected */}
          {activeRouteEntry && (
            <div className="ls-route-drawer" onClick={(e) => e.stopPropagation()}>
              <div className="ls-rd-head">
                <div className="ls-rd-title">
                  <span className="ls-flag">{countryFlag(activeRouteEntry.target?.country)}</span>
                  <div>
                    <strong>{activeRouteEntry.preset.label}</strong>
                    <span>
                      {activeRouteEntry.segmentCount} 段 · {activeRouteEntry.carrierName}入口 · 分段实测合计
                    </span>
                  </div>
                </div>
                <div className="ls-rd-total bb-mono">
                  {activeRouteEntry.hasFault ? (
                    <span className="is-down">FAULT</span>
                  ) : (
                    <>
                      <strong>{activeRouteEntry.totalMs.toFixed(1)}</strong>
                      <em> ms</em>
                    </>
                  )}
                </div>
                <button type="button" className="bb-icon-btn" onClick={() => setSelectedPresetId(null)} aria-label="返回总览">
                  <X size={14} />
                </button>
              </div>
              <div className="ls-rd-hops bb-mono">
                {activeRouteEntry.segments.map((seg, i) => (
                  <div key={i} className={`ls-rd-hop ${seg.fault ? 'is-down' : ''}`}>
                    <span className="ls-rd-hop-idx">{i + 1}</span>
                    <span className="ls-rd-hop-name">{seg.label}</span>
                    <span className="ls-rd-hop-ms">{seg.fault ? 'FAULT' : `${seg.ms.toFixed(1)} ms`}</span>
                  </div>
                ))}
              </div>
              <div className="ls-rd-bars">
                <div className="ls-rd-bars-head">
                  <span className="ls-rd-bars-label">
                    {activeForwardChain?.cells?.length
                      ? `${t('avail24h')} ${typeof activeForwardChain.availability_24h === 'number' ? `${(activeForwardChain.availability_24h * 100).toFixed(2)}%` : '—'}${typeof activeForwardChain.jitter_ms === 'number' ? ` · ${t('jitter')} ±${activeForwardChain.jitter_ms.toFixed(1)} ms` : ''}${activeForwardChain.loss_pct > 0 ? ` · ${activeForwardChain.loss_pct.toFixed(1)}% loss` : ''}`
                      : (lang === 'en' ? 'Live chain health snapshot (click canvas to reset)' : '实时链路健康快照（点击画布空白处返回全网总览）')}
                  </span>
                  {onOpenForwardMonitor && (
                    <button type="button" className="bb-tiny-btn" onClick={onOpenForwardMonitor}>
                      {lang === 'en' ? 'Full Matrix →' : '完整矩阵 →'}
                    </button>
                  )}
                </div>
                <div className="ls-24h-strip" aria-hidden="true">
                  {activeForwardChain?.cells?.length
                    ? Array.from(activeForwardChain.cells).map((ch, i) => (
                        <i
                          key={i}
                          className={
                            ch === 'b'
                              ? 'is-down'
                              : ch === 'd'
                                ? 'is-warn'
                                : ch === 'o'
                                  ? 'is-ok'
                                  : 'is-empty'
                          }
                          title={`#${i + 1}: ${ch === 'o' ? 'OK' : ch === 'd' ? 'Degraded' : ch === 'b' ? 'Down' : 'No data'}`}
                        />
                      ))
                    : Array.from({ length: 42 }).map((_, i) => (
                        <i
                          key={i}
                          className={activeRouteEntry.hasFault && i > 36 ? 'is-down' : activeRouteEntry.isHigh && i % 11 === 0 ? 'is-warn' : 'is-ok'}
                        />
                      ))}
                </div>
              </div>
            </div>
          )}

          {/* Node Quick Action Pill when Clicking a Server Card */}
          {selectedStation && !activeRouteEntry && (
            <div className="ls-route-drawer ls-node-drawer" onClick={(e) => e.stopPropagation()}>
              <div className="ls-rd-head">
                <div className="ls-rd-title">
                  <span className="ls-flag">{countryFlag(selectedStation.country)}</span>
                  <div>
                    <strong>{selectedStation.name}</strong>
                    <span>
                      {selectedStation.code} · {selectedStation.cityZh} · {resolveStationCarrier(selectedStation).longTag}
                    </span>
                  </div>
                </div>
                <div className="ls-node-actions">
                  <button
                    type="button"
                    className={fromId === selectedStation.id ? 'is-active' : ''}
                    onClick={() => onSetFrom(selectedStation.id)}
                  >
                    设为起点
                  </button>
                  <button
                    type="button"
                    className={toId === selectedStation.id ? 'is-active' : ''}
                    onClick={() => onSetTo(selectedStation.id)}
                  >
                    设为终点
                  </button>
                  <button
                    type="button"
                    className={cutIds.has(selectedStation.id) ? 'is-restore' : 'is-danger'}
                    onClick={() => onToggleCut(selectedStation.id)}
                  >
                    {cutIds.has(selectedStation.id) ? <RotateCcw size={12} /> : <Scissors size={12} />}
                    <span>{cutIds.has(selectedStation.id) ? '恢复' : '模拟断网'}</span>
                  </button>
                  {selectedStation.serverIndex !== null && (
                    <button type="button" onClick={() => openServerDetail(selectedStation.serverIndex!)}>
                      <ExternalLink size={12} />
                      <span>详情</span>
                    </button>
                  )}
                  <button type="button" className="bb-icon-btn" onClick={() => setSelectedStationId(null)}>
                    <X size={14} />
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>

        {/* LinkScope Right Telemetry Sidebar: 线路 / 独立节点 / 状态与事件 */}
        <aside className="ls-sidebar" aria-label="线路与独立节点侧栏">
          <div className="ls-side-section">
            <div className="ls-side-head">
              <span>线路</span>
              <em className="bb-mono">{routeEntries.length} 条</em>
            </div>
            <div className="ls-route-list">
              {routeEntries.map((item, idx) => {
                const active = selectedPresetId === item.preset.id
                return (
                  <button
                    key={item.preset.id}
                    type="button"
                    className={`ls-route-item ${active ? 'is-active' : ''} ${item.hasFault ? 'is-down' : item.isHigh ? 'is-warn' : ''}`}
                    onClick={() => {
                      setSelectedStationId(null)
                      setSelectedPresetId((cur) => (cur === item.preset.id ? null : item.preset.id))
                      onSetFrom(item.preset.fromId)
                      onSetTo(item.preset.toId)
                    }}
                  >
                    <i className="ls-route-bar" />
                    <span className="ls-flag">{countryFlag(item.target?.country)}</span>
                    <div className="ls-route-meta">
                      <strong>{displayChainLabel(item.preset.label, privacyMode, idx)}</strong>
                      <span>
                        {item.segmentCount} 段 · {item.carrierName} · 分段实测
                      </span>
                    </div>
                    <span className="ls-route-ms bb-mono">
                      {item.hasFault ? 'FAULT' : `${item.totalMs.toFixed(1)} ms`}
                    </span>
                  </button>
                )
              })}
            </div>
          </div>

          {layoutData.standalone.length > 0 && (
            <div className="ls-side-section">
              <div className="ls-side-head">
                <span>独立节点</span>
                <em className="bb-mono">{layoutData.standalone.length} 台</em>
              </div>
              <div className="ls-standalone-list">
                {layoutData.standalone.map((st) => {
                  const isCut = cutIds.has(st.id)
                  const down = !st.online || isCut
                  return (
                    <div
                      key={st.id}
                      className={`ls-standalone-item ${down ? 'is-down' : ''}`}
                      onClick={() => {
                        setSelectedPresetId(null)
                        setSelectedStationId(st.id)
                      }}
                    >
                      <i className="ls-route-bar" />
                      <span className="ls-flag">{countryFlag(st.country)}</span>
                      <div className="ls-route-meta">
                        <strong>{displayStationName(st, privacyMode)}</strong>
                        <span>{st.cityZh} · {resolveStationCarrier(st).shortTag}</span>
                      </div>
                      <div className="ls-standalone-right bb-mono">
                        <LedHealthBar online={st.online} cpuPct={st.cpuPct} isCut={isCut} />
                        <span>{down ? '离线' : `↑ ${formatSpeedCompact(st.uploadSpeed || st.downloadSpeed)}`}</span>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          <div className="ls-side-section">
            <div className="ls-side-head">
              <span>实时状态与事件</span>
              <Activity size={12} />
            </div>
            <div className="ls-events-list">
              {eventsList.map((ev) => (
                <div key={ev.id} className={`ls-event-item is-${ev.kind}`}>
                  <i className="ls-event-dot" />
                  <div className="ls-event-text">
                    <strong>{ev.title}</strong>
                    <span>{ev.subtitle}</span>
                  </div>
                  {ev.cutId && (
                    <button type="button" className="bb-tiny-btn is-restore" onClick={() => onToggleCut(ev.cutId!)}>
                      恢复
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        </aside>
      </div>
    </div>
  )
}
