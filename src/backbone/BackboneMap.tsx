import { useEffect, useMemo, useRef, useState } from 'react'
import { geoDistance, geoGraticule10, geoInterpolate, geoNaturalEarth1, geoOrthographic, geoPath, type GeoProjection } from 'd3-geo'
import { buildProbeLinks } from '../monitor/probe-links'
import { routeLatencyCss } from '../monitor/route-color'
import { pickLatencyRows } from '../ui/LatencyStrip'

/** false：沿用原版的线路画法，只把颜色换成所连节点的实测延迟（与 3D 地球一致，见 fiberPalette）。 */
const MONITOR_LINKS = false

function hexToRgbTriplet(css: string): string {
  const n = parseInt(css.slice(1), 16)
  return `${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}`
}
import type { FeatureCollection, Geometry } from 'geojson'
import { feature } from 'topojson-client'
import type { GeometryCollection, Topology } from 'topojson-specification'
import world50m from 'world-atlas/countries-50m.json'
import type { ActiveRouteTelemetry, BackboneFiber, BackboneGraph, BackboneHub, BackboneStation } from './backbone-model'
import { computeFleetDefaultCenter, opticalVelocity } from './backbone-model'
import { GLOBAL_HUB_DOTS, GLOBAL_SUBSEA_ATLAS, sampleSmoothCable } from './subsea-atlas'
import { BACKBONE_2D_ZOOM_MAX, BACKBONE_ZOOM_MAX, BACKBONE_ZOOM_MIN, wheelZoomFactor } from './zoom-math'

export type BackboneProjectionMode = '3d' | '2d'

export interface BackboneFocusTarget {
  coords: [number, number]
  zoom?: number
  seq: number
}

interface BackboneMapProps {
  graph: BackboneGraph
  route: ActiveRouteTelemetry
  mode: BackboneProjectionMode
  zoom: number
  resetSignal: number
  focusTarget?: BackboneFocusTarget | null
  showAllFlow: boolean
  autoOrbit: boolean
  cutIds: ReadonlySet<string>
  hoveredFiberId: string | null
  hoveredStationId: string | null
  selectedStationId: string | null
  selectedHubCode: string | null
  onZoomChange: (next: number) => void
  onSelectStation: (stationId: string | null) => void
  onSelectHub: (hubCode: string | null) => void
  onHoverFiber: (fiberId: string | null) => void
  onToggleCut: (id: string) => void
  onDoubleClickHub: (hub: BackboneHub) => void
  onUserInteract?: () => void
}

interface ScreenPoint {
  x: number
  y: number
  visible: boolean
}

interface HitFiber {
  fiber: BackboneFiber
  points: ScreenPoint[]
  midpoint: { x: number; y: number } | null
}

interface HitStation {
  station: BackboneStation
  x: number
  y: number
  visible: boolean
}

interface HitHub {
  hub: BackboneHub
  x: number
  y: number
  visible: boolean
  labelRect?: { x: number; y: number; w: number; h: number }
}

interface Shockwave {
  fiberId: string
  createdAt: number
  sparks: Array<{ angle: number; speed: number; size: number }>
}

const DEFAULT_PAN_2D: [number, number] = [0, 0]
const UNPACK_ZOOM_THRESHOLD = 2.25

/** Deterministic non-overlapping label offset vectors [dx, dy] per regional hub. */
const HUB_LABEL_OFFSETS: Record<string, [number, number]> = {
  SZX: [-14, -28], HKG: [-16, 26], TPE: [20, 24], TYO: [18, -26], OSA: [-18, 22], SIN: [-12, 24],
  ICN: [16, -24], SYD: [16, -20], MEL: [-16, 22], BOM: [-16, 22], DXB: [16, -20],
  SEA: [-18, -26], YVR: [-16, -28], SJC: [-20, -10], LAX: [20, 24], DAL: [18, 18],
  ORD: [14, -22], EWR: [16, -24], NYC: [18, -16], MIA: [16, 20], GRU: [16, 20], SCL: [-16, 20],
  LON: [-22, -24], DUB: [-24, -14], AMS: [16, -28], RBX: [-18, 16], PAR: [-20, 24],
  FRA: [20, -18], ZRH: [18, 18], MIL: [18, 24], MAD: [-18, 20], LIS: [-22, 16],
  STO: [16, -24], HEL: [20, -18], WAW: [20, -14], VIE: [18, 14], IST: [18, 18],
}

// Deterministic deep-space starfield (130 subtle stars around the 3D globe)
const STARFIELD = Array.from({ length: 130 }, (_, i) => {
  const s1 = Math.sin(i * 12.9898) * 43758.5453
  const s2 = Math.sin(i * 78.233 + 1.3) * 24634.6345
  const s3 = Math.sin(i * 39.425 + 4.7) * 19532.1234
  return {
    u: s1 - Math.floor(s1),
    v: s2 - Math.floor(s2),
    r: 0.45 + (s3 - Math.floor(s3)) * 1.15,
    phase: (i * 0.73) % (Math.PI * 2),
    tint: i % 5 === 0 ? '186, 230, 253' : i % 7 === 0 ? '253, 230, 138' : '226, 232, 240',
  }
})

// Pre-decode 50m high-resolution countries & pre-sample all global ambient cables once
const worldCountries50m = feature(
  world50m as unknown as Topology<{ countries: GeometryCollection }>,
  (world50m as unknown as Topology<{ countries: GeometryCollection }>).objects.countries,
) as unknown as FeatureCollection<Geometry>

const graticule = geoGraticule10()

const NATURAL_EARTH_BASE_SCALE = 1000
const naturalEarthPathCache = new Map<number, { land: Path2D; grat: Path2D }>()
function getNaturalEarthPaths(rotateLon: number): { land: Path2D; grat: Path2D } | null {
  if (typeof Path2D === 'undefined') return null
  const cached = naturalEarthPathCache.get(rotateLon)
  if (cached) return cached
  const unitProj = geoNaturalEarth1().rotate([rotateLon, 0]).scale(NATURAL_EARTH_BASE_SCALE).translate([0, 0])
  const toSvg = geoPath(unitProj)
  const entry = {
    land: new Path2D(toSvg(worldCountries50m) || ''),
    grat: new Path2D(toSvg(graticule) || ''),
  }
  naturalEarthPathCache.set(rotateLon, entry)
  return entry
}

const SAMPLED_AMBIENT_CABLES = GLOBAL_SUBSEA_ATLAS.map((cable) => ({
  ...cable,
  samples: sampleSmoothCable(cable.waypoints, 12),
}))

/**
 * monitor 主题：原版按线路名猜的配色（CN2 青、9929 紫…）换成这条线所连节点的实测延迟，
 * 与图例、节点栏、3D 地球同一色阶。
 */
function fiberPalette(fiber: BackboneFiber, from?: BackboneStation, to?: BackboneStation): { rgb: string; hex: string } {
  const css = routeLatencyCss([from, to], fiber.measured ? fiber.latencyMs : undefined)
  return { rgb: hexToRgbTriplet(css), hex: css }
}

function projectSamples(
  projection: GeoProjection,
  samples: readonly [number, number][],
  mode: BackboneProjectionMode,
  centerGeo: [number, number] | null,
  liftFactor = 0,
  cx = 0,
  cy = 0,
): ScreenPoint[] {
  const out: ScreenPoint[] = new Array(samples.length)
  const last = Math.max(1, samples.length - 1)
  for (let i = 0; i < samples.length; i++) {
    const pt = samples[i]
    const visible = mode === '2d' || !centerGeo || geoDistance(pt, centerGeo) <= Math.PI / 2 - 0.015
    if (!visible) {
      out[i] = { x: 0, y: 0, visible: false }
      continue
    }
    const proj = projection(pt)
    if (!proj || !Number.isFinite(proj[0]) || !Number.isFinite(proj[1])) {
      out[i] = { x: 0, y: 0, visible: false }
      continue
    }
    if (liftFactor > 0 && mode === '3d') {
      const t = i / last
      const lift = 1 + liftFactor * Math.sin(Math.PI * t)
      out[i] = {
        x: cx + (proj[0] - cx) * lift,
        y: cy + (proj[1] - cy) * lift,
        visible: true,
      }
    } else {
      out[i] = { x: proj[0], y: proj[1], visible: true }
    }
  }
  return out
}

/** Draw a smooth fanned fiber strand offset perpendicular to the curve tangent, tapering smoothly to 0 at endpoints. */
function strokeFannedStrand(
  ctx: CanvasRenderingContext2D,
  points: readonly ScreenPoint[],
  offsetPx: number,
  maxFraction = 1,
): void {
  const n = points.length
  if (n < 2) return
  const limit = Math.max(1, Math.floor((n - 1) * Math.min(1, Math.max(0, maxFraction))))
  let open = false
  let prevX = 0
  let prevY = 0

  ctx.beginPath()
  for (let i = 0; i <= limit; i++) {
    const p = points[i]
    if (!p.visible) {
      open = false
      continue
    }
    let sx = p.x
    let sy = p.y
    if (offsetPx !== 0 && i > 0 && i < n - 1) {
      const prev = points[i - 1]
      const next = points[i + 1]
      if (prev.visible && next.visible) {
        const tx = next.x - prev.x
        const ty = next.y - prev.y
        const len = Math.hypot(tx, ty)
        if (len > 0.01 && len < 180) {
          const t = i / (n - 1)
          const env = Math.pow(Math.sin(Math.PI * t), 1.2)
          sx += (-ty / len) * offsetPx * env
          sy += (tx / len) * offsetPx * env
        }
      }
    }
    if (open && Math.hypot(sx - prevX, sy - prevY) > 220) {
      open = false
    }
    if (!open) ctx.moveTo(sx, sy)
    else ctx.lineTo(sx, sy)
    prevX = sx
    prevY = sy
    open = true
  }
  ctx.stroke()
}

function sampleScreenAt(points: readonly ScreenPoint[], t: number): { x: number; y: number } | null {
  if (points.length < 2) return null
  const clamped = Math.max(0, Math.min(1, t))
  const f = clamped * (points.length - 1)
  const idx = Math.floor(f)
  const a = points[idx]
  const b = points[Math.min(idx + 1, points.length - 1)]
  if (!a?.visible || !b?.visible) return null
  if (Math.hypot(b.x - a.x, b.y - a.y) > 180) return null
  const u = f - idx
  return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u }
}

/** Draw a luminous optical packet with a smooth tapered comet tail along the polyline. */
function drawOpticalComet(
  ctx: CanvasRenderingContext2D,
  points: readonly ScreenPoint[],
  headT: number,
  tailLen: number,
  colorRGB: string,
  headRadius = 2.6,
  intensity = 1,
): void {
  const steps = 11
  for (let s = steps; s >= 1; s--) {
    const tA = headT - (s / steps) * tailLen
    const tB = headT - ((s - 1) / steps) * tailLen
    if (tA < 0 || tB > 1) continue
    const pA = sampleScreenAt(points, tA)
    const pB = sampleScreenAt(points, tB)
    if (!pA || !pB) continue
    const alpha = (1 - s / steps) * 0.82 * intensity
    ctx.strokeStyle = `rgba(${colorRGB}, ${alpha.toFixed(3)})`
    ctx.lineWidth = Math.max(0.7, (1 - s / steps) * 3.3 * intensity)
    ctx.beginPath()
    ctx.moveTo(pA.x, pA.y)
    ctx.lineTo(pB.x, pB.y)
    ctx.stroke()
  }
  const head = sampleScreenAt(points, headT)
  if (!head) return
  const halo = ctx.createRadialGradient(head.x, head.y, 0.4, head.x, head.y, headRadius * 4.6)
  halo.addColorStop(0, `rgba(255, 255, 255, ${(0.98 * intensity).toFixed(3)})`)
  halo.addColorStop(0.32, `rgba(${colorRGB}, ${(0.72 * intensity).toFixed(3)})`)
  halo.addColorStop(1, `rgba(${colorRGB}, 0)`)
  ctx.fillStyle = halo
  ctx.beginPath()
  ctx.arc(head.x, head.y, headRadius * 4.6, 0, Math.PI * 2)
  ctx.fill()

  ctx.fillStyle = `rgba(255, 255, 255, ${(0.96 * intensity).toFixed(3)})`
  ctx.beginPath()
  ctx.arc(head.x, head.y, headRadius * 0.85, 0, Math.PI * 2)
  ctx.fill()
}

function pointToSegmentDistSq(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const dx = bx - ax
  const dy = by - ay
  const lenSq = dx * dx + dy * dy
  if (lenSq < 0.0001) return (px - ax) ** 2 + (py - ay) ** 2
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq))
  const cx = ax + t * dx
  const cy = ay + t * dy
  return (px - cx) ** 2 + (py - cy) ** 2
}

export function BackboneMap({
  graph,
  route,
  mode,
  zoom,
  resetSignal,
  focusTarget,
  showAllFlow,
  autoOrbit,
  cutIds,
  hoveredFiberId,
  hoveredStationId,
  selectedStationId,
  selectedHubCode,
  onZoomChange,
  onSelectStation,
  onSelectHub,
  onHoverFiber,
  onToggleCut,
  onDoubleClickHub,
  onUserInteract,
}: BackboneMapProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [size, setSize] = useState({ width: 1280, height: 760 })
  const [hoverTooltip, setHoverTooltip] = useState<
    | { kind: 'station'; station: BackboneStation; isCut: boolean; x: number; y: number }
    | { kind: 'hub'; hub: BackboneHub; x: number; y: number }
    | { kind: 'fiber'; fiber: BackboneFiber; isFault: boolean; x: number; y: number }
    | null
  >(null)

  const fleetCenter = useMemo(() => computeFleetDefaultCenter(graph.hubs), [graph.hubs])
  const defaultRot3d = useMemo<[number, number]>(
    () => [-fleetCenter[0], Math.max(-56, Math.min(56, -fleetCenter[1]))],
    [fleetCenter],
  )
  // Pacific-centered meridian (-165) for APAC/Trans-Pacific fleets; Atlantic/Eurasia-centered (-10) for Europe/Americas/EMEA fleets
  const mapRotateLon = Math.abs(fleetCenter[0]) > 105 ? -165 : -10

  const camRef = useRef({
    rotation: [...defaultRot3d] as [number, number],
    targetRotation: null as [number, number] | null,
    velRot: [0, 0] as [number, number],
    pan: [...DEFAULT_PAN_2D] as [number, number],
    targetPan: null as [number, number] | null,
    velPan: [0, 0] as [number, number],
    zoom,
    targetZoom: zoom,
  })
  const dragRef = useRef<{
    pointerId: number
    lastX: number
    lastY: number
    startX: number
    startY: number
    moved: boolean
  } | null>(null)
  const hitStateRef = useRef<{ fibers: HitFiber[]; stations: HitStation[]; hubs: HitHub[] }>({ fibers: [], stations: [], hubs: [] })
  const projectionRef = useRef<GeoProjection | null>(null)
  const routeAnimStartRef = useRef<number>(performance.now())
  const shockwavesRef = useRef<Shockwave[]>([])
  const prevCutSetRef = useRef<Set<string>>(new Set())
  const lastReportedZoomRef = useRef(zoom)
  const activePointersRef = useRef<Map<number, { x: number; y: number }>>(new Map())
  const pinchRef = useRef<{ dist: number; zoom: number } | null>(null)
  const onZoomChangeRef = useRef(onZoomChange)
  onZoomChangeRef.current = onZoomChange
  const onUserInteractRef = useRef(onUserInteract)
  onUserInteractRef.current = onUserInteract

  // Sync external zoom prop (from + / - / reset buttons); ignore echoed wheel values so trackpad never stutters!
  useEffect(() => {
    if (Math.abs(zoom - lastReportedZoomRef.current) < 0.005) return
    const cam = camRef.current
    if (latestRef.current.mode === '2d' && cam.targetZoom > 0) {
      const ratio = zoom / cam.targetZoom
      const curPan = cam.targetPan ?? cam.pan
      cam.targetPan = [curPan[0] * ratio, curPan[1] * ratio]
    }
    cam.targetZoom = zoom
    lastReportedZoomRef.current = zoom
  }, [zoom])

  // Smooth camera fly-to on reset or mode switch
  useEffect(() => {
    camRef.current.targetRotation = [...defaultRot3d]
    camRef.current.targetPan = [...DEFAULT_PAN_2D]
    camRef.current.velRot = [0, 0]
    camRef.current.velPan = [0, 0]
  }, [resetSignal, mode, defaultRot3d])

  // Smooth camera fly-to a specific geo hub or corridor
  useEffect(() => {
    if (!focusTarget) return
    const cam = camRef.current
    const sz = latestRef.current.size
    const targetZ = focusTarget.zoom ?? cam.targetZoom
    cam.velRot = [0, 0]
    cam.velPan = [0, 0]
    if (latestRef.current.mode === '3d') {
      cam.targetRotation = [
        -focusTarget.coords[0],
        Math.max(-62, Math.min(62, -focusTarget.coords[1])),
      ]
    } else {
      const baseScale = Math.min(sz.width / 4.7, sz.height / 2.45)
      const cx = sz.width * 0.515
      const cy = sz.height * 0.485
      const probeProj = geoNaturalEarth1()
        .rotate([latestRef.current.mapRotateLon, 0])
        .scale(baseScale * targetZ)
        .translate([cx, cy])
      const pt = probeProj(focusTarget.coords)
      if (pt) {
        cam.targetPan = [cx - pt[0], cy - pt[1]]
      }
    }
    cam.targetZoom = targetZ
    lastReportedZoomRef.current = Math.round(targetZ * 100) / 100
  }, [focusTarget])

  const applyAnchoredZoom = (rawZoom: number, mx: number, my: number) => {
    const { mode: m, size: sz } = latestRef.current
    const cam = camRef.current
    const minZoom = BACKBONE_ZOOM_MIN
    const maxZoom = m === '3d' ? BACKBONE_ZOOM_MAX : BACKBONE_2D_ZOOM_MAX
    const oldZ = cam.targetZoom
    const nextZ = Math.max(minZoom, Math.min(maxZoom, rawZoom))
    if (Math.abs(nextZ - oldZ) < 0.0005) return

    const cx = sz.width * 0.515
    const cy = sz.height * 0.485

    if (m === '2d') {
      const ratio = nextZ / oldZ
      const curPan = cam.targetPan ?? cam.pan
      const nextPanX = (mx - cx) - ((mx - cx) - curPan[0]) * ratio
      const nextPanY = (my - cy) - ((my - cy) - curPan[1]) * ratio
      cam.targetPan = [nextPanX, nextPanY]
      cam.velPan = [0, 0]
    } else if (nextZ > oldZ && projectionRef.current?.invert) {
      const geo = projectionRef.current.invert([mx, my])
      if (geo && Number.isFinite(geo[0]) && Number.isFinite(geo[1])) {
        const curRot = cam.targetRotation ?? cam.rotation
        const dLon = ((-geo[0] - curRot[0] + 540) % 360) - 180
        const dLat = Math.max(-62, Math.min(62, -geo[1])) - curRot[1]
        const pull = Math.min(0.28, (nextZ / oldZ - 1) * 0.65)
        cam.targetRotation = [
          curRot[0] + dLon * pull,
          Math.max(-65, Math.min(65, curRot[1] + dLat * pull)),
        ]
        cam.velRot = [0, 0]
      }
    }

    cam.targetZoom = nextZ
    const rounded = Math.round(nextZ * 100) / 100
    if (Math.abs(rounded - lastReportedZoomRef.current) >= 0.01) {
      lastReportedZoomRef.current = rounded
      onZoomChangeRef.current(rounded)
    }
  }

  // Native non-passive wheel & Safari trackpad pinch listener
  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return

    const handleNativeWheel = (e: WheelEvent) => {
      e.preventDefault()
      onUserInteractRef.current?.()
      const rect = canvas.getBoundingClientRect()
      applyAnchoredZoom(
        camRef.current.targetZoom * wheelZoomFactor(e),
        e.clientX - rect.left,
        e.clientY - rect.top,
      )
    }

    type SafariGestureEvent = Event & { scale?: number; clientX?: number; clientY?: number }
    let gestureBaseZoom: number | null = null
    const handleGestureStart = (e: Event) => {
      e.preventDefault()
      onUserInteractRef.current?.()
      gestureBaseZoom = camRef.current.targetZoom
    }
    const handleGestureChange = (e: Event) => {
      e.preventDefault()
      if (activePointersRef.current.size >= 2) return
      const ge = e as SafariGestureEvent
      if (gestureBaseZoom !== null && typeof ge.scale === 'number' && Number.isFinite(ge.scale) && ge.scale > 0) {
        const rect = canvas.getBoundingClientRect()
        const mx = typeof ge.clientX === 'number' ? ge.clientX - rect.left : rect.width * 0.515
        const my = typeof ge.clientY === 'number' ? ge.clientY - rect.top : rect.height * 0.485
        applyAnchoredZoom(gestureBaseZoom * ge.scale, mx, my)
      }
    }
    const handleGestureEnd = (e: Event) => {
      e.preventDefault()
      gestureBaseZoom = null
    }

    canvas.addEventListener('wheel', handleNativeWheel, { passive: false })
    canvas.addEventListener('gesturestart', handleGestureStart, { passive: false } as AddEventListenerOptions)
    canvas.addEventListener('gesturechange', handleGestureChange, { passive: false } as AddEventListenerOptions)
    canvas.addEventListener('gestureend', handleGestureEnd, { passive: false } as AddEventListenerOptions)
    return () => {
      canvas.removeEventListener('wheel', handleNativeWheel)
      canvas.removeEventListener('gesturestart', handleGestureStart)
      canvas.removeEventListener('gesturechange', handleGestureChange)
      canvas.removeEventListener('gestureend', handleGestureEnd)
    }
  }, [])

  // Trigger laser sweep reveal whenever the active route hops change
  const activeRouteKey = useMemo(
    () => `${route.from?.id || ''}->${route.to?.id || ''}:${route.hops.map((h) => h.fiberId).join(',')}`,
    [route.from?.id, route.to?.id, route.hops],
  )
  useEffect(() => {
    routeAnimStartRef.current = performance.now()
  }, [activeRouteKey])

  // Fire crimson shockwave + optical sparks whenever new cuts appear
  useEffect(() => {
    const now = performance.now()
    const prev = prevCutSetRef.current
    const makeSparks = () => Array.from({ length: 10 }, (_, k) => ({
      angle: (k / 10) * Math.PI * 2 + (k % 2) * 0.25,
      speed: 22 + (k % 4) * 14,
      size: 1.2 + (k % 3) * 0.7,
    }))
    for (const id of cutIds) {
      if (!prev.has(id)) {
        if (graph.fiberMap.has(id)) {
          shockwavesRef.current.push({ fiberId: id, createdAt: now, sparks: makeSparks() })
        } else {
          let added = 0
          for (const f of graph.fibers) {
            if (f.fromId === id || f.toId === id) {
              shockwavesRef.current.push({ fiberId: f.id, createdAt: now, sparks: makeSparks() })
              if (++added >= 3) break
            }
          }
        }
      }
    }
    prevCutSetRef.current = new Set(cutIds)
  }, [cutIds, graph])

  // Pre-sample smooth Catmull-Rom curves with distinct parallel corridor lanes so lines between the same hubs NEVER mash into one blob!
  const sampledFibers = useMemo(() => {
    const groups = new Map<string, BackboneFiber[]>()
    for (const fiber of graph.fibers) {
      const f = graph.stationMap.get(fiber.fromId)
      const t = graph.stationMap.get(fiber.toId)
      const key = f && t ? [f.code, t.code].sort().join('--') : fiber.id
      const list = groups.get(key) ?? []
      list.push(fiber)
      groups.set(key, list)
    }

    return graph.fibers.map((fiber) => {
      const f = graph.stationMap.get(fiber.fromId)
      const t = graph.stationMap.get(fiber.toId)
      const key = f && t ? [f.code, t.code].sort().join('--') : fiber.id
      const peers = groups.get(key) || [fiber]
      const laneIdx = peers.indexOf(fiber)
      const centered = laneIdx - (peers.length - 1) / 2
      const baseSamples = sampleSmoothCable(fiber.waypoints, 14)

      // Fan parallel routes cleanly across distinct latitude lanes proportional to distance
      const spreadDeg = fiber.distanceKm > 5000 ? 2.6 : fiber.distanceKm > 800 ? 1.4 : 0.45
      const maxOffset = Math.max(-10, Math.min(10, centered * spreadDeg))
      const samples: [number, number][] = peers.length > 1 && fiber.distanceKm > 160
        ? baseSamples.map(([lon, lat], i) => {
          const env = Math.sin(Math.PI * (i / Math.max(1, baseSamples.length - 1)))
          return [lon, Math.max(-84, Math.min(84, lat + maxOffset * env))]
        })
        : baseSamples

      return {
        fiber,
        palette: fiberPalette(fiber, f, t),
        samples,
      }
    })
  }, [graph.fibers, graph.stationMap])

  // Keep latest props in a ref for locked 60fps loop
  const latestRef = useRef({
    graph,
    route,
    mode,
    showAllFlow,
    autoOrbit,
    cutIds,
    hoveredFiberId,
    hoveredStationId,
    selectedStationId,
    selectedHubCode,
    size,
    sampledFibers,
    mapRotateLon,
  })
  latestRef.current = {
    graph,
    route,
    mode,
    showAllFlow,
    autoOrbit,
    cutIds,
    hoveredFiberId,
    hoveredStationId,
    selectedStationId,
    selectedHubCode,
    size,
    sampledFibers,
    mapRotateLon,
  }

  // Track viewport resize
  useEffect(() => {
    const el = containerRef.current
    if (!el) return
    const update = () => {
      const rect = el.getBoundingClientRect()
      if (rect.width > 0 && rect.height > 0) {
        setSize({ width: rect.width, height: rect.height })
      }
    }
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [])

  // Dedicated 60fps HiDPI Canvas Render Loop
  useEffect(() => {
    let raf = 0
    let bg2dCanvas: HTMLCanvasElement | null = null
    let bg2dKey = ''

    const draw = (now: number) => {
      const canvas = canvasRef.current
      if (!canvas) {
        raf = requestAnimationFrame(draw)
        return
      }
      const {
        graph: g,
        route: r,
        mode: m,
        showAllFlow: allFlow,
        autoOrbit: orbit,
        cutIds: cuts,
        hoveredFiberId: hovFid,
        hoveredStationId: hovSid,
        selectedStationId: selSid,
        selectedHubCode: selHub,
        size: sz,
        sampledFibers: sFibers,
      } = latestRef.current

      const dpr = Math.min(window.devicePixelRatio || 1, 2)
      const targetW = Math.round(sz.width * dpr)
      const targetH = Math.round(sz.height * dpr)
      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW
        canvas.height = targetH
      }

      const ctx = canvas.getContext('2d')
      if (!ctx) {
        raf = requestAnimationFrame(draw)
        return
      }

      // 1. Camera physics (matched zoom/pan easing so cursor-anchored 2D zoom never drifts!)
      const cam = camRef.current
      if (Math.abs(cam.targetZoom - cam.zoom) < 0.0005) {
        cam.zoom = cam.targetZoom
      } else {
        cam.zoom += (cam.targetZoom - cam.zoom) * 0.22
      }

      if (!dragRef.current) {
        if (cam.targetRotation) {
          const dLon = cam.targetRotation[0] - cam.rotation[0]
          const dLat = cam.targetRotation[1] - cam.rotation[1]
          if (Math.hypot(dLon, dLat) < 0.08) {
            cam.rotation = [...cam.targetRotation]
            cam.targetRotation = null
          } else {
            cam.rotation = [cam.rotation[0] + dLon * 0.12, cam.rotation[1] + dLat * 0.12]
          }
        } else if (Math.hypot(cam.velRot[0], cam.velRot[1]) > 0.015) {
          cam.rotation = [
            cam.rotation[0] + cam.velRot[0],
            Math.max(-68, Math.min(68, cam.rotation[1] + cam.velRot[1])),
          ]
          cam.velRot = [cam.velRot[0] * 0.91, cam.velRot[1] * 0.91]
        } else if (orbit && m === '3d') {
          cam.rotation = [cam.rotation[0] - 0.075, cam.rotation[1]]
        }

        if (cam.targetPan) {
          const dx = cam.targetPan[0] - cam.pan[0]
          const dy = cam.targetPan[1] - cam.pan[1]
          if (Math.hypot(dx, dy) < 0.4) {
            cam.pan = [...cam.targetPan]
            cam.targetPan = null
          } else {
            cam.pan = [cam.pan[0] + dx * 0.22, cam.pan[1] + dy * 0.22]
          }
        } else if (Math.hypot(cam.velPan[0], cam.velPan[1]) > 0.1) {
          cam.pan = [cam.pan[0] + cam.velPan[0], cam.pan[1] + cam.velPan[1]]
          cam.velPan = [cam.velPan[0] * 0.9, cam.velPan[1] * 0.9]
        }
      }

      ctx.save()
      ctx.scale(dpr, dpr)
      ctx.clearRect(0, 0, sz.width, sz.height)

      // Deep-space twinkling starfield backdrop (gives cinematic depth around 3D globe)
      if (m === '3d') {
        for (let i = 0; i < STARFIELD.length; i++) {
          const st = STARFIELD[i]
          const alpha = 0.12 + 0.28 * (0.5 + 0.5 * Math.sin(now * 0.0012 + st.phase))
          ctx.fillStyle = `rgba(${st.tint}, ${alpha.toFixed(3)})`
          ctx.beginPath()
          ctx.arc(st.u * sz.width, st.v * sz.height, st.r, 0, Math.PI * 2)
          ctx.fill()
        }
      }

      const cx = sz.width * 0.515
      const cy = sz.height * 0.485
      let projection: GeoProjection
      let centerGeo: [number, number] | null = null
      let globeRadius = 0

      if (m === '3d') {
        globeRadius = Math.min(sz.width, sz.height) * 0.435 * cam.zoom
        projection = geoOrthographic()
          .translate([cx, cy])
          .scale(globeRadius)
          .rotate(cam.rotation)
          .clipAngle(90)
        centerGeo = [-cam.rotation[0], -cam.rotation[1]]
      } else {
        const baseScale = Math.min(sz.width / 4.7, sz.height / 2.45)
        projection = geoNaturalEarth1()
          .rotate([latestRef.current.mapRotateLon, 0])
          .scale(baseScale * cam.zoom)
          .translate([cx + cam.pan[0], cy + cam.pan[1]])
      }

      const pathCtx = geoPath(projection, ctx)
      projectionRef.current = projection

      // 2. Backdrop Sphere + Dual-Layer Atmospheric Fresnel Glow (3D)
      if (m === '3d') {
        const outerAura = ctx.createRadialGradient(cx, cy, globeRadius * 0.94, cx, cy, globeRadius * 1.24)
        outerAura.addColorStop(0, 'rgba(56, 189, 248, 0.22)')
        outerAura.addColorStop(0.35, 'rgba(99, 102, 241, 0.09)')
        outerAura.addColorStop(0.75, 'rgba(14, 165, 233, 0.03)')
        outerAura.addColorStop(1, 'rgba(4, 7, 13, 0)')
        ctx.fillStyle = outerAura
        ctx.beginPath()
        ctx.arc(cx, cy, globeRadius * 1.24, 0, Math.PI * 2)
        ctx.fill()

        const ocean = ctx.createRadialGradient(
          cx - globeRadius * 0.24,
          cy - globeRadius * 0.26,
          globeRadius * 0.06,
          cx,
          cy,
          globeRadius,
        )
        ocean.addColorStop(0, '#122138')
        ocean.addColorStop(0.55, '#09111f')
        ocean.addColorStop(0.88, '#050a14')
        ocean.addColorStop(1, '#0e223d')
        ctx.beginPath()
        pathCtx({ type: 'Sphere' })
        ctx.fillStyle = ocean
        ctx.fill()

        ctx.save()
        ctx.beginPath()
        pathCtx({ type: 'Sphere' })
        ctx.clip()
      }

      // Fine coordinate graticule + High-res 50m Landmass with luminous coastal rim
      if (m === '2d') {
        const baseScale = Math.min(sz.width / 4.7, sz.height / 2.45)
        const s = baseScale * cam.zoom
        const tx = cx + cam.pan[0]
        const ty = cy + cam.pan[1]
        const rotLon = latestRef.current.mapRotateLon
        const key = `${targetW}x${targetH}:${dpr}:${rotLon}:${s.toFixed(3)}:${tx.toFixed(2)}:${ty.toFixed(2)}`
        const paths = getNaturalEarthPaths(rotLon)
        if (paths) {
          if (!bg2dCanvas) bg2dCanvas = document.createElement('canvas')
          if (bg2dCanvas.width !== targetW || bg2dCanvas.height !== targetH) {
            bg2dCanvas.width = targetW
            bg2dCanvas.height = targetH
            bg2dKey = ''
          }
          if (bg2dKey !== key) {
            const bctx = bg2dCanvas.getContext('2d')
            if (bctx) {
              bctx.setTransform(dpr, 0, 0, dpr, 0, 0)
              bctx.clearRect(0, 0, sz.width, sz.height)
              bctx.save()
              bctx.translate(tx, ty)
              const factor = s / NATURAL_EARTH_BASE_SCALE
              bctx.scale(factor, factor)

              bctx.strokeStyle = 'rgba(148, 163, 184, 0.085)'
              bctx.lineWidth = 0.55 / factor
              bctx.stroke(paths.grat)

              bctx.fillStyle = '#0f1828'
              bctx.fill(paths.land)
              bctx.strokeStyle = 'rgba(56, 189, 248, 0.16)'
              bctx.lineWidth = 1.9 / factor
              bctx.stroke(paths.land)
              bctx.strokeStyle = 'rgba(148, 186, 224, 0.34)'
              bctx.lineWidth = 0.65 / factor
              bctx.stroke(paths.land)
              bctx.restore()
            }
            bg2dKey = key
          }
          ctx.drawImage(bg2dCanvas, 0, 0, sz.width, sz.height)
        } else {
          ctx.beginPath()
          pathCtx(graticule)
          ctx.strokeStyle = 'rgba(148, 163, 184, 0.085)'
          ctx.lineWidth = 0.55
          ctx.stroke()

          ctx.beginPath()
          pathCtx(worldCountries50m)
          ctx.fillStyle = '#0f1828'
          ctx.fill()
          ctx.strokeStyle = 'rgba(56, 189, 248, 0.16)'
          ctx.lineWidth = 1.9
          ctx.stroke()
          ctx.strokeStyle = 'rgba(148, 186, 224, 0.34)'
          ctx.lineWidth = 0.65
          ctx.stroke()
        }
      } else {
        ctx.beginPath()
        pathCtx(graticule)
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.085)'
        ctx.lineWidth = 0.55
        ctx.stroke()

        ctx.beginPath()
        pathCtx(worldCountries50m)
        ctx.fillStyle = '#0f1828'
        ctx.fill()
        ctx.strokeStyle = 'rgba(56, 189, 248, 0.16)'
        ctx.lineWidth = 1.9
        ctx.stroke()
        ctx.strokeStyle = 'rgba(148, 186, 224, 0.34)'
        ctx.lineWidth = 0.65
        ctx.stroke()
      }

      // Warm-cyan coastal landing hub night-light halos
      const shimmer = 0.55 + 0.45 * Math.sin(now * 0.0018)
      for (let i = 0; i < GLOBAL_HUB_DOTS.length; i++) {
        const hub = GLOBAL_HUB_DOTS[i]
        if (m === '3d' && centerGeo && geoDistance(hub.coords, centerGeo) > Math.PI / 2 - 0.02) continue
        const p = projection(hub.coords)
        if (!p) continue
        const pulse = 0.32 + 0.26 * (i % 2 === 0 ? shimmer : 1 - shimmer)
        const glow = ctx.createRadialGradient(p[0], p[1], 0.5, p[0], p[1], 8.5)
        glow.addColorStop(0, i % 3 === 0 ? `rgba(253, 224, 150, ${(pulse * 0.65).toFixed(3)})` : `rgba(125, 211, 252, ${(pulse * 0.7).toFixed(3)})`)
        glow.addColorStop(1, 'rgba(56, 189, 248, 0)')
        ctx.fillStyle = glow
        ctx.beginPath()
        ctx.arc(p[0], p[1], 8.5, 0, Math.PI * 2)
        ctx.fill()

        ctx.fillStyle = `rgba(224, 242, 254, ${(pulse * 0.95).toFixed(3)})`
        ctx.beginPath()
        ctx.arc(p[0], p[1], 1.2, 0, Math.PI * 2)
        ctx.fill()
      }

      if (m === '3d') {
        const rim = ctx.createRadialGradient(cx, cy, globeRadius * 0.82, cx, cy, globeRadius)
        rim.addColorStop(0, 'rgba(56, 189, 248, 0)')
        rim.addColorStop(0.86, 'rgba(56, 189, 248, 0.09)')
        rim.addColorStop(1, 'rgba(125, 211, 252, 0.34)')
        ctx.fillStyle = rim
        ctx.beginPath()
        ctx.arc(cx, cy, globeRadius, 0, Math.PI * 2)
        ctx.fill()
        ctx.restore()

        ctx.beginPath()
        pathCtx({ type: 'Sphere' })
        ctx.strokeStyle = 'rgba(125, 211, 252, 0.3)'
        ctx.lineWidth = 1.0
        ctx.stroke()
      }

      // 3. Global Ambient Subsea Atlas (multi-hued subtle optical ocean web + faint living micro-pulses)
      ctx.save()
      ctx.globalCompositeOperation = 'lighter'
      ctx.lineCap = 'round'
      ctx.lineJoin = 'round'

      const ambientRegionColor: Record<string, string> = {
        transpac: '56, 189, 248',
        asia: '45, 212, 191',
        'eu-asia': '129, 140, 248',
        transatl: '96, 165, 250',
        americas: '148, 163, 224',
      }

      if (!MONITOR_LINKS) SAMPLED_AMBIENT_CABLES.forEach((cable, cIdx) => {
        const pts = projectSamples(projection, cable.samples, m, centerGeo)
        const rgb = ambientRegionColor[cable.region] || '72, 148, 212'
        const baseAlpha = allFlow ? 0.24 : cable.region === 'transpac' || cable.region === 'asia' ? 0.2 : 0.14
        ctx.strokeStyle = `rgba(${rgb}, ${baseAlpha})`
        ctx.lineWidth = 0.82
        strokeFannedStrand(ctx, pts, 0)
        for (let s = 1; s < cable.strands; s++) {
          const sign = s % 2 === 0 ? 1 : -1
          const tier = Math.ceil(s / 2)
          ctx.strokeStyle = `rgba(${rgb}, ${(baseAlpha * 0.65).toFixed(3)})`
          ctx.lineWidth = 0.58
          strokeFannedStrand(ctx, pts, sign * tier * 4.6 * Math.min(1.5, cam.zoom))
        }
        // Subtle living background optical grain traveling across major global ocean cables
        if (cIdx % 2 === 0) {
          const t = ((now * 0.00011) + cIdx * 0.19) % 1
          const pt = sampleScreenAt(pts, t)
          if (pt) {
            ctx.fillStyle = `rgba(${rgb}, 0.55)`
            ctx.beginPath()
            ctx.arc(pt.x, pt.y, 1.4, 0, Math.PI * 2)
            ctx.fill()
          }
        }
      })

      // 4. Probe Fleet Fibers (Multi-Spectrum Corridors + Hover-Station Illumination + All-Routes Flow Mode)
      const hitFibers: HitFiber[] = []
      const faultMidpoints: Array<{ fiber: BackboneFiber; x: number; y: number }> = []
      const projectedFiberMap = new Map<string, ScreenPoint[]>()
      const elevatedFiberMap = new Map<string, ScreenPoint[]>()

      if (MONITOR_LINKS) {
        // monitor 主题：每条线 = 一台节点到一个延迟探测目标的实测延迟，按最新延迟上色（与 3D 地球一致）
        ctx.save()
        ctx.globalCompositeOperation = 'source-over'
        const focusStations = new Set<string>()
        if (hovSid) focusStations.add(hovSid)
        const links = buildProbeLinks(g.stations, pickLatencyRows)
        const hasFocusLink = links.some((l) => focusStations.has(l.stationId))
        links.forEach((link, lIdx) => {
          const span = geoDistance(link.from, link.to)
          if (span < 0.006) return
          const interp = geoInterpolate(link.from, link.to)
          const samples: [number, number][] = Array.from({ length: 48 }, (_, i) => interp(i / 47) as [number, number])
          const lift = m === '3d' ? Math.min(0.06, span * 0.03) : 0
          const pts = projectSamples(projection, samples, m, centerGeo, lift, cx, cy)
          const focus = focusStations.has(link.stationId)
          if (!allFlow && !focus) return // 光束开关关掉时只画鼠标所指节点的线
          const dim = hasFocusLink && !focus
          const rgb = hexToRgbTriplet(link.css)
          // A thin bright thread in a soft halo, then pulses with short trails moving along it
          const body = focus ? 0.95 : dim ? 0.14 : link.online ? 0.75 : 0.6
          if (!link.online) ctx.setLineDash([4, 4])
          ctx.strokeStyle = `rgba(${rgb}, ${(body * 0.16).toFixed(3)})`
          ctx.lineWidth = focus ? 6 : 4.5
          strokeFannedStrand(ctx, pts, 0)
          ctx.strokeStyle = `rgba(${rgb}, ${body.toFixed(3)})`
          ctx.lineWidth = focus ? 1.8 : 1.3
          strokeFannedStrand(ctx, pts, 0)
          ctx.setLineDash([])
          if (!link.online || dim) return
          let px = 0
          for (let i = 1; i < pts.length; i++) {
            if (pts[i].visible && pts[i - 1].visible) px += Math.hypot(pts[i].x - pts[i - 1].x, pts[i].y - pts[i - 1].y)
          }
          if (px < 12) return
          const st = g.stationMap.get(link.stationId)
          const mbps = st ? ((st.uploadSpeed + st.downloadSpeed) * 8) / 1_000_000 : 0
          const packets = Math.max(2, Math.min(14, Math.round((px / 70) * (0.7 + Math.min(1.2, Math.sqrt(mbps) * 0.15)) * (focus ? 1.5 : 1))))
          // Lower latency = faster: 60–200 px per second along the line
          const pxPerMs = (60 + 140 * Math.max(0, 1 - link.ms / 300)) / 1000
          const tail = Math.min(0.25, 22 / px)
          for (let k = 0; k < packets; k++) {
            const head = ((now * pxPerMs) / px + k / packets + lIdx * 0.173) % 1
            drawOpticalComet(ctx, pts, head, tail, rgb, focus ? 2.1 : 1.7, focus ? 1 : 0.9)
          }
        })
        ctx.restore()
      } else sFibers.forEach(({ fiber, palette, samples }, fIdx) => {
        const pts = projectSamples(projection, samples, m, centerGeo)
        projectedFiberMap.set(fiber.id, pts)

        // Elevated 3D orbital arc for active/hovered long-haul routes (adds dramatic 3D height above the ocean!)
        const isActive = r.activeFiberIds.has(fiber.id)
        const isFault = r.faultFiberIds.has(fiber.id)
        const isStationHighlight = !!hovSid && (fiber.fromId === hovSid || fiber.toId === hovSid)
        const isHov = hovFid === fiber.id || isStationHighlight

        if ((isActive || isHov || allFlow) && m === '3d' && fiber.distanceKm > 300) {
          const lift = Math.min(0.11, 0.025 + (fiber.distanceKm / 14000) * 0.085)
          elevatedFiberMap.set(fiber.id, projectSamples(projection, samples, m, centerGeo, lift, cx, cy))
        }

        const visiblePts = pts.filter((p) => p.visible)
        const mid = visiblePts.length > 0 ? visiblePts[Math.floor(visiblePts.length / 2)] : null
        hitFibers.push({ fiber, points: elevatedFiberMap.get(fiber.id) || pts, midpoint: mid ? { x: mid.x, y: mid.y } : null })

        if (isFault) {
          if (mid) faultMidpoints.push({ fiber, x: mid.x, y: mid.y })
          for (let s = 1; s <= 4; s++) {
            const sign = s % 2 === 0 ? 1 : -1
            const tier = Math.ceil(s / 2)
            ctx.strokeStyle = `rgba(137, 135, 129, ${s <= 2 ? 0.48 : 0.28})`
            ctx.lineWidth = 0.95
            strokeFannedStrand(ctx, pts, sign * tier * 5.6 * Math.min(1.4, cam.zoom))
          }
          ctx.strokeStyle = 'rgba(137, 135, 129, 0.42)'
          ctx.lineWidth = isHov ? 7.2 : 5.2
          strokeFannedStrand(ctx, pts, 0)
          ctx.save()
          ctx.setLineDash([6, 5])
          ctx.lineDashOffset = -(now * 0.028) % 11
          ctx.strokeStyle = isHov ? '#f0efec' : '#a9a7a0'
          ctx.lineWidth = isHov ? 2.2 : 1.65
          strokeFannedStrand(ctx, pts, 0)
          ctx.restore()
        } else if (!isActive) {
          // monitor 没有转发链数据：所有线路都按原版「真实链路」的醒目样式画（更粗、带流光），否则全是 0.85px 的淡线
          const isRealChain = true
          const drawPts = (allFlow || isHov) ? (elevatedFiberMap.get(fiber.id) || pts) : pts
          const focusGlow = isHov ? 1 : allFlow && isRealChain ? 0.85 : isRealChain ? 0.56 : 0.3
          const dimFactor = (hovFid || hovSid) && !isHov ? 0.45 : 1

          // Ground shadow track when elevated in All-Flow or Hover mode
          if (drawPts !== pts && (allFlow || isHov)) {
            ctx.strokeStyle = `rgba(${palette.rgb}, 0.14)`
            ctx.lineWidth = 1.2
            strokeFannedStrand(ctx, pts, 0)
          }

          const strands = isHov ? 4 : Math.min(3, fiber.strands)
          for (let s = 1; s < strands; s++) {
            const sign = s % 2 === 0 ? 1 : -1
            const tier = Math.ceil(s / 2)
            ctx.strokeStyle = `rgba(${palette.rgb}, ${(0.28 * focusGlow * dimFactor).toFixed(3)})`
            ctx.lineWidth = 0.72
            strokeFannedStrand(ctx, drawPts, sign * tier * 4.8 * Math.min(1.4, cam.zoom))
          }

          if (isHov || (allFlow && isRealChain)) {
            ctx.strokeStyle = `rgba(${palette.rgb}, ${(0.28 * dimFactor).toFixed(3)})`
            ctx.lineWidth = isHov ? 5.8 : 3.8
            strokeFannedStrand(ctx, drawPts, 0)
          }

          const mainWidth = isHov ? 2.1 : isRealChain ? (allFlow ? 1.55 : 1.15) : 0.85
          // Dark edge under the line so it reads on bright land and on the sea alike
          ctx.strokeStyle = `rgba(2, 6, 13, ${(0.5 * dimFactor).toFixed(3)})`
          ctx.lineWidth = mainWidth + 2.2
          strokeFannedStrand(ctx, drawPts, 0)
          ctx.strokeStyle = isHov
            ? '#f0f9ff'
            : `rgba(${palette.rgb}, ${(focusGlow * dimFactor).toFixed(3)})`
          ctx.lineWidth = mainWidth
          strokeFannedStrand(ctx, drawPts, 0)

          // In "全网流光" mode or when hovering a server/fiber, stream luminous colored comets across ALL real forward chains!
          if ((allFlow && isRealChain) || isHov) {
            const p = ((now * 0.00023) + fIdx * 0.17) % 1
            drawOpticalComet(ctx, drawPts, p, 0.14, palette.rgb, isHov ? 2.3 : 1.9, isHov ? 1 : 0.82)
          }
        }
      })

      // 5. Active Route 3D Elevated Optical Laser Beam + Ocean-Floor Ground Shadow + Comet-Tail Pulses
      const sweepElapsed = now - routeAnimStartRef.current
      const sweepProgress = Math.min(1, sweepElapsed / 560)
      const easeSweep = 1 - Math.pow(1 - sweepProgress, 3)

      r.hops.forEach((hop, hopIdx) => {
        const fiber = g.fiberMap.get(hop.fiberId)
        if (!fiber) return
        const palette = fiberPalette(fiber, g.stationMap.get(fiber.fromId), g.stationMap.get(fiber.toId))
        const surfaceRaw = projectedFiberMap.get(hop.fiberId)
        const elevatedRaw = elevatedFiberMap.get(hop.fiberId) || surfaceRaw
        if (!surfaceRaw || !elevatedRaw || elevatedRaw.length < 2) return

        const reversed = fiber.fromId !== hop.fromId
        const directedSurface = reversed ? [...surfaceRaw].reverse() : surfaceRaw
        const directedPts = reversed ? [...elevatedRaw].reverse() : elevatedRaw
        const isHov = hovFid === hop.fiberId || (!!hovSid && (hop.fromId === hovSid || hop.toId === hovSid))

        const hopStart = hopIdx / Math.max(1, r.hops.length)
        const hopEnd = (hopIdx + 1) / Math.max(1, r.hops.length)
        const hopFrac = Math.max(0, Math.min(1, (easeSweep - hopStart) / Math.max(0.01, hopEnd - hopStart)))
        if (hopFrac <= 0) return

        // Soft ocean-floor shadow track directly beneath the elevated 3D arc
        if (elevatedRaw !== surfaceRaw) {
          ctx.save()
          ctx.setLineDash([3, 5])
          ctx.strokeStyle = `rgba(${palette.rgb}, 0.24)`
          ctx.lineWidth = 1.1
          strokeFannedStrand(ctx, directedSurface, 0, hopFrac)
          ctx.restore()
        }

        // Parallel glowing optical ribbon strands
        for (let s = 1; s <= 3; s++) {
          const sign = s % 2 === 0 ? 1 : -1
          const tier = Math.ceil(s / 2)
          ctx.strokeStyle = `rgba(${palette.rgb}, ${s <= 2 ? 0.38 : 0.22})`
          ctx.lineWidth = 0.9
          strokeFannedStrand(ctx, directedPts, sign * tier * 4.4 * Math.min(1.3, cam.zoom), hopFrac)
        }
        // Wide luminous bloom
        ctx.strokeStyle = `rgba(${palette.rgb}, 0.36)`
        ctx.lineWidth = isHov ? 11 : 8.2
        strokeFannedStrand(ctx, directedPts, 0, hopFrac)
        // Electric core
        ctx.strokeStyle = `rgba(${palette.rgb}, 0.82)`
        ctx.lineWidth = isHov ? 4.2 : 3.1
        strokeFannedStrand(ctx, directedPts, 0, hopFrac)
        // Pure white-hot inner filament
        ctx.strokeStyle = '#ffffff'
        ctx.lineWidth = isHov ? 2.0 : 1.45
        strokeFannedStrand(ctx, directedPts, 0, hopFrac)

        // Triple streaming optical comet pulses
        if (hopFrac >= 0.98) {
          const speedFactor = 0.00025 + (hop.percentC / 100) * 0.00024
          const phase1 = ((now * speedFactor) + hopIdx * 0.31) % 1
          const phase2 = (phase1 + 0.33) % 1
          const phase3 = (phase1 + 0.66) % 1
          drawOpticalComet(ctx, directedPts, phase1, 0.18, palette.rgb, 2.9, 1)
          drawOpticalComet(ctx, directedPts, phase2, 0.13, palette.rgb, 2.2, 0.86)
          drawOpticalComet(ctx, directedPts, phase3, 0.09, '224, 242, 254', 1.7, 0.7)
        }
      })

      // 6. Dual Crimson Cut Shockwaves + Optical Sparks
      shockwavesRef.current = shockwavesRef.current.filter((sw) => now - sw.createdAt < 1250)
      for (const sw of shockwavesRef.current) {
        const hit = hitFibers.find((hf) => hf.fiber.id === sw.fiberId)
        if (!hit?.midpoint) continue
        const p = (now - sw.createdAt) / 1250
        const ease = 1 - Math.pow(1 - p, 2.4)
        const r1 = 6 + ease * 58
        const r2 = 4 + Math.max(0, ease - 0.16) * 44
        const alpha = (1 - p) * 0.9

        ctx.strokeStyle = `rgba(244, 63, 94, ${alpha.toFixed(3)})`
        ctx.lineWidth = 2.4 * (1 - p * 0.5)
        ctx.beginPath()
        ctx.arc(hit.midpoint.x, hit.midpoint.y, r1, 0, Math.PI * 2)
        ctx.stroke()

        if (r2 > 5) {
          ctx.strokeStyle = `rgba(253, 164, 175, ${(alpha * 0.6).toFixed(3)})`
          ctx.lineWidth = 1.2
          ctx.beginPath()
          ctx.arc(hit.midpoint.x, hit.midpoint.y, r2, 0, Math.PI * 2)
          ctx.stroke()
        }

        // Flying crimson sparks
        for (const sp of sw.sparks) {
          const dist = ease * sp.speed
          const sx = hit.midpoint.x + Math.cos(sp.angle) * dist
          const sy = hit.midpoint.y + Math.sin(sp.angle) * dist
          ctx.fillStyle = `rgba(254, 205, 211, ${(alpha * 0.95).toFixed(3)})`
          ctx.beginPath()
          ctx.arc(sx, sy, sp.size * (1 - p * 0.6), 0, Math.PI * 2)
          ctx.fill()
        }
      }

      ctx.restore() // exit additive blending

      // 7. Fault Callout Glass Pill on Canvas
      if (faultMidpoints.length > 0) {
        const primary = faultMidpoints[0]
        const label = `× ${primary.fiber.label.split('(')[0].trim().slice(0, 16)}${faultMidpoints.length > 1 ? ` +${faultMidpoints.length - 1}` : ''}`
        ctx.save()
        ctx.font = '600 10.5px "JetBrains Mono", ui-monospace, monospace'
        const tw = ctx.measureText(label).width
        const bw = tw + 20
        const bh = 22
        const bx = primary.x - bw / 2
        const by = primary.y - 30
        ctx.fillStyle = 'rgba(69, 10, 22, 0.92)'
        ctx.strokeStyle = 'rgba(244, 63, 94, 0.78)'
        ctx.lineWidth = 1
        ctx.beginPath()
        ctx.roundRect(bx, by, bw, bh, 11)
        ctx.fill()
        ctx.stroke()
        ctx.fillStyle = '#fecdd3'
        ctx.textAlign = 'center'
        ctx.textBaseline = 'middle'
        ctx.fillText(label, primary.x, by + bh / 2 + 0.5)
        ctx.restore()
      }

      // 8. Cyber-Optical Regional Hub Beacons (clustered at macro zoom, unpacked radial constellation at deep zoom)
      const activeIds = new Set<string>()
      const activeHubCodes = new Set<string>()
      const endpointHubCodes = new Set<string>()
      if (r.from) {
        activeIds.add(r.from.id)
        activeHubCodes.add(r.from.code)
        endpointHubCodes.add(r.from.code)
      }
      if (r.to) {
        activeIds.add(r.to.id)
        activeHubCodes.add(r.to.code)
        endpointHubCodes.add(r.to.code)
      }
      for (const h of r.hops) {
        activeIds.add(h.fromId)
        activeIds.add(h.toId)
        activeHubCodes.add(h.fromCode)
        activeHubCodes.add(h.toCode)
      }

      const hitStations: HitStation[] = []
      const hitHubs: HitHub[] = []
      const sonarPhase = (now * 0.00055) % 1
      const reticleAngle = now * 0.0009
      const unpackMulti = cam.zoom >= UNPACK_ZOOM_THRESHOLD

      for (const hub of g.hubs) {
        const visible = m === '2d' || !centerGeo || geoDistance(hub.coords, centerGeo) <= Math.PI / 2 - 0.02
        const proj = visible ? projection(hub.coords) : null
        const hx = proj ? proj[0] : -999
        const hy = proj ? proj[1] : -999
        const isVis = visible && !!proj && Number.isFinite(hx) && Number.isFinite(hy)
        if (!isVis) {
          hitHubs.push({ hub, x: hx, y: hy, visible: false })
          continue
        }

        const isMulti = hub.stations.length > 1
        const isEndpointHub = endpointHubCodes.has(hub.code)
        const isOnRouteHub = activeHubCodes.has(hub.code)
        const isSelectedHub = selHub === hub.code
        const cutCount = hub.stations.filter((s) => !s.online || cuts.has(s.id)).length
        const allDown = cutCount >= hub.stations.length
        const partialDown = cutCount > 0 && !allDown
        const hubFlow = hub.stations.reduce((sum, s) => sum + s.uploadSpeed + s.downloadSpeed, 0)
        const flowNorm = Math.min(1, hubFlow / 120_000_000)

        // Deep-zoom radial unpacking for multi-node hubs (e.g. LAX 11 servers)
        if (isMulti && unpackMulti) {
          // Glowing central city hub anchor
          const anchorGlow = ctx.createRadialGradient(hx, hy, 1, hx, hy, 22)
          anchorGlow.addColorStop(0, 'rgba(56, 189, 248, 0.35)')
          anchorGlow.addColorStop(1, 'rgba(56, 189, 248, 0)')
          ctx.fillStyle = anchorGlow
          ctx.beginPath()
          ctx.arc(hx, hy, 22, 0, Math.PI * 2)
          ctx.fill()

          ctx.strokeStyle = 'rgba(125, 211, 252, 0.45)'
          ctx.lineWidth = 1
          ctx.beginPath()
          ctx.arc(hx, hy, 5.5, 0, Math.PI * 2)
          ctx.stroke()

          const count = hub.stations.length
          const ringRadius = Math.min(108, 48 + count * 4.5)
          hub.stations.forEach((station, idx) => {
            const angle = (idx / count) * Math.PI * 2 - Math.PI / 2
            const sx = hx + Math.cos(angle) * ringRadius * 1.24
            const sy = hy + Math.sin(angle) * ringRadius * 0.92
            hitStations.push({ station, x: sx, y: sy, visible: true })

            const isCut = cuts.has(station.id)
            const offline = !station.online || isCut
            const isSel = station.id === selSid || station.id === hovSid
            const isOnRoute = activeIds.has(station.id)

            // Delicate luminous spoke from city hub to server node
            ctx.save()
            ctx.setLineDash([2, 3])
            ctx.strokeStyle = offline ? 'rgba(244, 63, 94, 0.5)' : isSel || isOnRoute ? 'rgba(125, 211, 252, 0.72)' : 'rgba(148, 163, 184, 0.3)'
            ctx.lineWidth = isSel ? 1.2 : 0.85
            ctx.beginPath()
            ctx.moveTo(hx, hy)
            ctx.lineTo(sx, sy)
            ctx.stroke()
            ctx.restore()

            const dotR = isSel ? 5.2 : isOnRoute ? 4.3 : 3.5
            const fill = offline ? '#f43f5e' : isOnRoute ? '#f0f9ff' : '#34d399'
            const nodeHalo = ctx.createRadialGradient(sx, sy, 1, sx, sy, 13)
            nodeHalo.addColorStop(0, offline ? 'rgba(244, 63, 94, 0.5)' : isOnRoute ? 'rgba(56, 189, 248, 0.55)' : 'rgba(52, 211, 153, 0.35)')
            nodeHalo.addColorStop(1, 'rgba(0,0,0,0)')
            ctx.fillStyle = nodeHalo
            ctx.beginPath()
            ctx.arc(sx, sy, 13, 0, Math.PI * 2)
            ctx.fill()

            ctx.fillStyle = fill
            ctx.strokeStyle = '#05080f'
            ctx.lineWidth = 1.25
            ctx.beginPath()
            ctx.arc(sx, sy, dotR, 0, Math.PI * 2)
            ctx.fill()
            ctx.stroke()

            // Crisp readable node pill beside each unpacked server
            ctx.save()
            ctx.font = '500 10px "Inter Tight", "PingFang SC", sans-serif'
            const shortTag = station.shortName.split('·')[0].trim().slice(0, 10)
            const tw = ctx.measureText(shortTag).width
            const onRight = Math.cos(angle) >= -0.15
            const lx = onRight ? sx + 8 : sx - tw - 18
            const ly = sy - 9
            ctx.fillStyle = isSel ? 'rgba(14, 38, 68, 0.96)' : 'rgba(7, 13, 24, 0.9)'
            ctx.strokeStyle = offline ? 'rgba(244, 63, 94, 0.65)' : isSel || isOnRoute ? 'rgba(56, 189, 248, 0.78)' : 'rgba(148, 163, 184, 0.3)'
            ctx.lineWidth = isSel ? 1.1 : 0.8
            ctx.beginPath()
            ctx.roundRect(lx, ly, tw + 12, 18, 5)
            ctx.fill()
            ctx.stroke()
            ctx.fillStyle = offline ? '#fda4af' : '#f1f5f9'
            ctx.textAlign = 'left'
            ctx.textBaseline = 'middle'
            ctx.fillText(shortTag, lx + 6, ly + 9.5)
            ctx.restore()
          })
          continue
        }

        if (!isMulti) {
          hitStations.push({ station: hub.stations[0], x: hx, y: hy, visible: true })
        }

        // Soft glowing ocean aura underneath each Hub Beacon
        const hubAuraR = isMulti ? 26 : 18
        const hubAura = ctx.createRadialGradient(hx, hy, 1, hx, hy, hubAuraR)
        hubAura.addColorStop(
          0,
          allDown
            ? 'rgba(244, 63, 94, 0.45)'
            : isEndpointHub || isSelectedHub
              ? 'rgba(56, 189, 248, 0.48)'
              : 'rgba(52, 211, 153, 0.28)',
        )
        hubAura.addColorStop(1, 'rgba(0, 0, 0, 0)')
        ctx.fillStyle = hubAura
        ctx.beginPath()
        ctx.arc(hx, hy, hubAuraR, 0, Math.PI * 2)
        ctx.fill()

        // Expanding dual sonar rings + rotating targeting reticle on active endpoints or selected hub
        if (isEndpointHub || isSelectedHub) {
          const ringR = 7 + sonarPhase * 19
          const ringAlpha = (1 - sonarPhase) * 0.72
          ctx.strokeStyle = allDown
            ? `rgba(244, 63, 94, ${ringAlpha.toFixed(3)})`
            : `rgba(56, 189, 248, ${ringAlpha.toFixed(3)})`
          ctx.lineWidth = 1.3
          ctx.beginPath()
          ctx.arc(hx, hy, ringR, 0, Math.PI * 2)
          ctx.stroke()

          // Rotating segmented cyber reticle
          ctx.save()
          ctx.strokeStyle = allDown ? 'rgba(251, 113, 133, 0.72)' : 'rgba(125, 211, 252, 0.68)'
          ctx.lineWidth = 1.15
          const retR = isMulti ? 14 : 11
          for (let seg = 0; seg < 4; seg++) {
            const a0 = reticleAngle + (seg * Math.PI) / 2
            ctx.beginPath()
            ctx.arc(hx, hy, retR, a0, a0 + 0.55)
            ctx.stroke()
          }
          ctx.restore()
        }

        // Hub outer cluster ring + live bandwidth throughput arc
        const hubRadius = isMulti ? Math.min(11.5, 6.4 + Math.sqrt(hub.realCount) * 1.45) : isEndpointHub ? 5.6 : 4.4
        if (isMulti || isEndpointHub || isSelectedHub) {
          ctx.fillStyle = allDown
            ? 'rgba(244, 63, 94, 0.24)'
            : partialDown
              ? 'rgba(251, 146, 60, 0.2)'
              : isEndpointHub || isSelectedHub
                ? 'rgba(56, 189, 248, 0.24)'
                : 'rgba(56, 189, 248, 0.13)'
          ctx.strokeStyle = allDown
            ? 'rgba(244, 63, 94, 0.78)'
            : partialDown
              ? 'rgba(251, 146, 60, 0.78)'
              : isSelectedHub || isEndpointHub
                ? 'rgba(186, 230, 253, 0.85)'
                : 'rgba(96, 165, 250, 0.55)'
          ctx.lineWidth = isSelectedHub ? 1.6 : 1.1
          ctx.beginPath()
          ctx.arc(hx, hy, hubRadius, 0, Math.PI * 2)
          ctx.fill()
          ctx.stroke()

          // Live traffic arc hugging the hub ring
          if (!allDown && flowNorm > 0.04) {
            ctx.strokeStyle = '#38bdf8'
            ctx.lineWidth = 1.8
            ctx.beginPath()
            ctx.arc(hx, hy, hubRadius + 2.2, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.max(0.18, flowNorm))
            ctx.stroke()
          }
        }

        // Bright beacon core
        const coreR = isMulti ? 3.8 : isEndpointHub ? 4.0 : 3.2
        ctx.fillStyle = allDown ? '#fb7185' : isEndpointHub ? '#ffffff' : isOnRouteHub ? '#7dd3fc' : '#34d399'
        ctx.strokeStyle = '#05080f'
        ctx.lineWidth = 1.2
        ctx.beginPath()
        ctx.arc(hx, hy, coreR, 0, Math.PI * 2)
        ctx.fill()
        ctx.stroke()

        // Sleek glassmorphic Hub Telemetry Pill with colored left status bar & hairline leader
        const [ox, oy] = HUB_LABEL_OFFSETS[hub.code] || [18, -22]
        const anchorX = hx + ox
        const anchorY = hy + oy
        const primaryStation = hub.stations[0]
        const badgePrimary = `${hub.code} ${hub.cityZh}`
        const badgeSecondary = isMulti
          ? (cutCount > 0 ? `${hub.stations.length - cutCount}/${hub.stations.length}` : `${hub.realCount}台`)
          : primaryStation.shortName.split('·')[0].trim().slice(0, 8)

        ctx.save()
        ctx.font = '600 10px "JetBrains Mono", "PingFang SC", monospace'
        const w1 = ctx.measureText(badgePrimary).width
        ctx.font = '600 9.5px "JetBrains Mono", "PingFang SC", monospace'
        const w2 = ctx.measureText(badgeSecondary).width
        const bw = w1 + w2 + 26
        const bh = 22
        const bx = ox < 0 ? anchorX - bw : anchorX
        const by = anchorY - bh / 2

        // Hairline leader line
        ctx.strokeStyle = allDown
          ? 'rgba(244, 63, 94, 0.58)'
          : isSelectedHub || isEndpointHub
            ? 'rgba(125, 211, 252, 0.68)'
            : 'rgba(148, 163, 184, 0.36)'
        ctx.lineWidth = 0.85
        ctx.beginPath()
        ctx.moveTo(hx, hy)
        ctx.lineTo(ox < 0 ? bx + bw : bx, anchorY)
        ctx.stroke()

        // Frosted dark glass pill
        ctx.fillStyle = isSelectedHub ? 'rgba(12, 34, 62, 0.95)' : 'rgba(6, 12, 22, 0.88)'
        ctx.strokeStyle = allDown
          ? 'rgba(244, 63, 94, 0.72)'
          : partialDown
            ? 'rgba(251, 146, 60, 0.68)'
            : isSelectedHub || isEndpointHub
              ? 'rgba(125, 211, 252, 0.68)'
              : 'rgba(148, 163, 184, 0.28)'
        ctx.lineWidth = isSelectedHub ? 1.2 : 0.85
        ctx.beginPath()
        ctx.roundRect(bx, by, bw, bh, 6)
        ctx.fill()
        ctx.stroke()

        // Left glowing accent strip
        ctx.fillStyle = allDown ? '#f43f5e' : partialDown ? '#fb923c' : isEndpointHub || isSelectedHub ? '#38bdf8' : '#34d399'
        ctx.beginPath()
        ctx.roundRect(bx + 3, by + 4, 2.5, bh - 8, 1.5)
        ctx.fill()

        ctx.font = '600 10px "JetBrains Mono", "PingFang SC", monospace'
        ctx.fillStyle = allDown ? '#fda4af' : isEndpointHub || isSelectedHub ? '#f8fafc' : '#cbd5e1'
        ctx.textAlign = 'left'
        ctx.textBaseline = 'middle'
        ctx.fillText(badgePrimary, bx + 10, anchorY + 0.5)

        // Subtle inner badge for count/name
        ctx.font = '600 9.5px "JetBrains Mono", "PingFang SC", monospace'
        ctx.fillStyle = allDown || partialDown ? '#fb7185' : isMulti ? '#38bdf8' : 'rgba(148, 163, 184, 0.9)'
        ctx.fillText(badgeSecondary, bx + 17 + w1, anchorY + 0.5)
        ctx.restore()

        if (isMulti) {
          hitHubs.push({ hub, x: hx, y: hy, visible: true, labelRect: { x: bx, y: by, w: bw, h: bh } })
        }
      }

      hitStateRef.current = { fibers: hitFibers, stations: hitStations, hubs: hitHubs }
      ctx.restore()
      raf = requestAnimationFrame(draw)
    }

    raf = requestAnimationFrame(draw)
    return () => cancelAnimationFrame(raf)
  }, [])

  const hitTest = (x: number, y: number): { hub?: BackboneHub; station?: BackboneStation; fiber?: BackboneFiber } => {
    const { hubs, stations, fibers } = hitStateRef.current

    for (const h of hubs) {
      if (!h.visible) continue
      const r = h.labelRect
      if (r && x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h) {
        return { hub: h.hub }
      }
      if ((x - h.x) ** 2 + (y - h.y) ** 2 < 18 * 18) {
        return { hub: h.hub }
      }
    }

    let bestStation: BackboneStation | undefined
    let bestStationDist = 16 * 16
    for (const s of stations) {
      if (!s.visible) continue
      const d2 = (x - s.x) ** 2 + (y - s.y) ** 2
      if (d2 < bestStationDist) {
        bestStationDist = d2
        bestStation = s.station
      }
    }
    if (bestStation) return { station: bestStation }
    // monitor 主题不画节点间的推断线路，也就没有可悬停的线路
    if (MONITOR_LINKS) return {}

    let bestFiber: BackboneFiber | undefined
    let bestFiberDist = 9 * 9
    for (const f of fibers) {
      const pts = f.points
      for (let i = 0; i < pts.length - 1; i++) {
        const a = pts[i]
        const b = pts[i + 1]
        if (!a.visible || !b.visible) continue
        if (Math.hypot(b.x - a.x, b.y - a.y) > 200) continue
        const d2 = pointToSegmentDistSq(x, y, a.x, a.y, b.x, b.y)
        if (d2 < bestFiberDist) {
          bestFiberDist = d2
          bestFiber = f.fiber
        }
      }
    }
    return bestFiber ? { fiber: bestFiber } : {}
  }

  const getLocalPos = (e: React.PointerEvent<HTMLCanvasElement> | React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect()
    return { x: e.clientX - rect.left, y: e.clientY - rect.top }
  }

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId)
    onUserInteractRef.current?.()
    activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    if (activePointersRef.current.size === 2) {
      const [p1, p2] = [...activePointersRef.current.values()]
      pinchRef.current = {
        dist: Math.max(10, Math.hypot(p2.x - p1.x, p2.y - p1.y)),
        zoom: camRef.current.targetZoom,
      }
      dragRef.current = null
      camRef.current.velRot = [0, 0]
      camRef.current.velPan = [0, 0]
      return
    }
    if (activePointersRef.current.size > 2) return
    camRef.current.targetRotation = null
    camRef.current.targetPan = null
    camRef.current.velRot = [0, 0]
    camRef.current.velPan = [0, 0]
    dragRef.current = {
      pointerId: e.pointerId,
      lastX: e.clientX,
      lastY: e.clientY,
      startX: e.clientX,
      startY: e.clientY,
      moved: false,
    }
  }

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (activePointersRef.current.has(e.pointerId)) {
      activePointersRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
    }
    if (activePointersRef.current.size === 2 && pinchRef.current) {
      const [p1, p2] = [...activePointersRef.current.values()]
      const dist = Math.max(10, Math.hypot(p2.x - p1.x, p2.y - p1.y))
      const rect = e.currentTarget.getBoundingClientRect()
      const mx = (p1.x + p2.x) / 2 - rect.left
      const my = (p1.y + p2.y) / 2 - rect.top
      applyAnchoredZoom(pinchRef.current.zoom * (dist / pinchRef.current.dist), mx, my)
      return
    }
    const drag = dragRef.current
    if (drag && drag.pointerId === e.pointerId) {
      const dx = e.clientX - drag.lastX
      const dy = e.clientY - drag.lastY
      drag.lastX = e.clientX
      drag.lastY = e.clientY
      if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 3.5) {
        drag.moved = true
        setHoverTooltip(null)
      }
      const cam = camRef.current
      if (mode === '3d') {
        const sens = 0.24 / Math.max(0.7, cam.zoom)
        const rLon = dx * sens
        const rLat = -dy * sens
        cam.rotation = [
          cam.rotation[0] + rLon,
          Math.max(-68, Math.min(68, cam.rotation[1] + rLat)),
        ]
        cam.velRot = [rLon * 0.85, rLat * 0.85]
      } else {
        cam.pan = [cam.pan[0] + dx, cam.pan[1] + dy]
        cam.velPan = [dx * 0.85, dy * 0.85]
      }
      return
    }

    const { x, y } = getLocalPos(e)
    const hit = hitTest(x, y)
    if (hit.hub) {
      onHoverFiber(null)
      e.currentTarget.style.cursor = 'pointer'
      if (hit.hub.code !== selectedHubCode) {
        setHoverTooltip({ kind: 'hub', hub: hit.hub, x, y })
      } else {
        setHoverTooltip(null)
      }
    } else if (hit.station) {
      onHoverFiber(null)
      e.currentTarget.style.cursor = 'pointer'
      if (hit.station.id !== selectedStationId) {
        setHoverTooltip({ kind: 'station', station: hit.station, isCut: cutIds.has(hit.station.id), x, y })
      } else {
        setHoverTooltip(null)
      }
    } else if (hit.fiber) {
      onHoverFiber(hit.fiber.id)
      e.currentTarget.style.cursor = 'pointer'
      setHoverTooltip({
        kind: 'fiber',
        fiber: hit.fiber,
        isFault: route.faultFiberIds.has(hit.fiber.id),
        x,
        y,
      })
    } else {
      onHoverFiber(null)
      e.currentTarget.style.cursor = 'grab'
      setHoverTooltip(null)
    }
  }

  const handlePointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    activePointersRef.current.delete(e.pointerId)
    if (activePointersRef.current.size < 2 && pinchRef.current) {
      pinchRef.current = null
    }
    const drag = dragRef.current
    if (!drag || drag.pointerId !== e.pointerId) return
    dragRef.current = null
    if (drag.moved) return

    const { x, y } = getLocalPos(e)
    const hit = hitTest(x, y)
    if (hit.hub) {
      onSelectStation(null)
      onSelectHub(hit.hub.code === selectedHubCode ? null : hit.hub.code)
    } else if (hit.station) {
      onSelectHub(null)
      onSelectStation(hit.station.id === selectedStationId ? null : hit.station.id)
    } else {
      // monitor 主题：没有断缆沙盘，点光缆和点空白一样只清除选择
      onSelectStation(null)
      onSelectHub(null)
    }
  }

  const handleDoubleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const { x, y } = getLocalPos(e)
    const hit = hitTest(x, y)
    if (hit.hub) {
      onDoubleClickHub(hit.hub)
    } else if (hit.station) {
      const hub = graph.hubMap.get(hit.station.code)
      if (hub) onDoubleClickHub(hub)
    }
  }

  return (
    <div ref={containerRef} className="bb-canvas-wrap">
      <canvas
        ref={canvasRef}
        className="bb-canvas"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
        onDoubleClick={handleDoubleClick}
        onPointerLeave={() => {
          onHoverFiber(null)
          setHoverTooltip(null)
        }}
        role="img"
        aria-label="Global Optical Backbone 实时光缆拓扑图"
      />

      {hoverTooltip && (
        <div
          className="bb-hover-tip"
          style={{
            left: Math.min(size.width - 260, Math.max(12, hoverTooltip.x + 16)),
            top: Math.max(12, hoverTooltip.y - 50),
          }}
        >
          {hoverTooltip.kind === 'hub' ? (
            <>
              <div className="bb-hover-tip-head">
                <span className="bb-dot is-up" />
                <strong>{hoverTooltip.hub.cityZh} · {hoverTooltip.hub.city}</strong>
                <span className="bb-mono">{hoverTooltip.hub.code}</span>
              </div>
              <div className="bb-hover-tip-sub">
                共 {hoverTooltip.hub.realCount} 台（在线 {hoverTooltip.hub.onlineCount}）
                <div className="bb-hover-tip-hint">单击看机群明细 · 双击飞至中心并放大散开</div>
              </div>
            </>
          ) : hoverTooltip.kind === 'station' ? (
            <>
              <div className="bb-hover-tip-head">
                <span className={`bb-dot ${!hoverTooltip.station.online || hoverTooltip.isCut ? 'is-down' : 'is-up'}`} />
                <strong>{hoverTooltip.station.shortName}</strong>
                <span className="bb-mono">{hoverTooltip.station.code}</span>
              </div>
              <div className="bb-hover-tip-sub">
                {hoverTooltip.isCut
                  ? '已模拟切断 · 点击恢复或设为端节点'
                  : hoverTooltip.station.online
                    ? `${hoverTooltip.station.cityZh}${hoverTooltip.station.pingMs ? ` · ${hoverTooltip.station.pingMs} ms` : ''}${hoverTooltip.station.returnRouteSummary ? ` · ${hoverTooltip.station.returnRouteSummary.replace(/\bunknown\b|回程未知/gi, '未知')}` : ''}`
                    : '真实离线'}
              </div>
            </>
          ) : (
            <>
              <div className="bb-hover-tip-head">
                <span className={`bb-dot ${hoverTooltip.isFault ? 'is-down' : 'is-up'}`} />
                <strong>{hoverTooltip.fiber.label}</strong>
              </div>
              <div className="bb-hover-tip-sub bb-mono">
                {hoverTooltip.fiber.latencyMs.toFixed(1)} ms ({hoverTooltip.fiber.measured ? '实测' : '估算'}) · {hoverTooltip.fiber.distanceKm.toLocaleString()} km · {opticalVelocity(hoverTooltip.fiber.distanceKm, hoverTooltip.fiber.latencyMs).percentC}% c
                <div className="bb-hover-tip-hint">
                  {/* 海缆名与走向按地理位置推断，只有延迟来自节点实测 */}
                  线路走向为示意 · {hoverTooltip.fiber.measured ? '延迟为节点实测' : '延迟按距离估算'}
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}
