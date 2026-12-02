import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { geoEquirectangular, geoPath } from 'd3-geo'
import type { FeatureCollection, Geometry } from 'geojson'
import { feature } from 'topojson-client'
import type { GeometryCollection, Topology } from 'topojson-specification'
import world50m from 'world-atlas/countries-50m.json'
import type { ForwardChainData } from '../types'
import {
  computeFleetDefaultCenter,
  formatSpeedCompact,
  opticalVelocity,
  type ActiveRouteTelemetry,
  type BackboneFiber,
  type BackboneGraph,
  type BackboneHub,
  type BackboneStation,
} from './backbone-model'
import { resolveFiberCarrier, resolveStationCarrier, type CarrierProfile } from './carrier-tier'
import type { BackboneFocusTarget } from './BackboneMap'
import {
  GLOBAL_HUB_DOTS,
  GLOBAL_SUBSEA_ATLAS,
  buildRealisticCorridorWaypoints,
  inferSubseaCableLabel,
  sampleSmoothCable,
} from './subsea-atlas'
import {
  analyzeVisitorRoute,
  fetchLiveVisitorBundle,
  type DirectOriginProbe,
  type LiveVisitorTelemetry,
  type VisitorRouteAnalysis,
} from './visitor-trace'
import {
  BACKBONE_3D_ZOOM_MAX,
  clampBackboneZoom,
  globeDistanceForZoom,
  overlayHeight,
  wheelZoomFactor,
} from './zoom-math'
import {
  GLOBE_STYLE_STORAGE_KEY,
  GlobeTileManager,
  readStoredGlobeMapStyle,
  type GlobeMapStyle,
} from './globe-tiles'
import {
  buildSurfaceRibbonGeometry,
  createCartographicCableMaterial,
} from './globe-beams'
import { buildRouteNetwork, composeRoutePath, sampleNetworkEdge, type LonLat } from './route-network'
import { buildFlowSystem, flowTimeScale, updateFlowSystem, type FlowRouteSpec, type FlowSystem } from './link-flow'
import { buildProbeLinks, probeTargets, type ProbeTarget } from '../monitor/probe-links'
import { buildGlowLine } from '../monitor/glow-line'
import { routeLatencyHex } from '../monitor/route-color'
import { latencyCss } from '../monitor/latency-palette'
import { pickLatencyRows } from '../ui/LatencyStrip'
import { greatCircleKm } from './backbone-model'

/**
 * 线条画法。false：沿用原版的线路粒子流（贴地沿地理走向流动），只把颜色换成所连节点的实测延迟
 * （src/monitor/route-color.ts）。true：v0.2–0.3 试过的「探测点 → 节点」抬高光束，放大后会穿过镜头附近，已停用。
 */
const MONITOR_LINKS = false
/** 线路中段的海缆名 / 线路类型标签是推测的，monitor 主题不显示 */
const SHOW_ROUTE_APEX = false
import {
  buildMemberGlobeOverlay,
  compactMemberClientIps,
  formatBytesCompact,
  formatMemberPinDisplay,
  formatRelativeTime,
  layoutGlobeOverlayLabels,
  localizeMemberCity,
  maskMemberUsername,
  type AdminMemberActivityPayload,
  type MemberGlobeOverlay,
  type OverlayLabelInput,
  type ScreenBoxObstacle,
} from './admin-members'

export type BackboneGlobeLens = 'routing' | 'visitor' | 'heatmap'

function formatMaskedIpDisplay(ip: string, hide: boolean): string {
  if (!hide || !ip || ip === 'UNKNOWN') return ip
  if (ip.includes(':')) {
    const segs = ip.split(':').filter(Boolean)
    return segs.length >= 2 ? `${segs[0]}:${segs[1]}::••••` : '••••::••••'
  }
  const parts = ip.split('.')
  if (parts.length === 4) return `${parts[0]}.${parts[1]}.•••.•••`
  return ip.slice(0, 6) + '•••'
}

interface BackboneGlobe3DProps {
  graph: BackboneGraph
  route: ActiveRouteTelemetry
  forwardChains?: ForwardChainData[]
  zoom: number
  resetSignal: number
  focusTarget?: BackboneFocusTarget | null
  showAllFlow: boolean
  autoOrbit: boolean
  horizonTilt: boolean
  cutIds: ReadonlySet<string>
  hoveredFiberId: string | null
  hoveredStationId: string | null
  selectedHubCode: string | null
  onZoomChange: (next: number) => void
  onSelectStation: (stationId: string | null) => void
  onSelectHub: (hubCode: string | null) => void
  onHoverFiber: (fiberId: string | null) => void
  onToggleCut: (id: string) => void
  onDoubleClickHub: (hub: BackboneHub) => void
  onUserInteract?: () => void
  onWebGLUnavailable?: () => void
}

interface ProjectedMarker {
  hub: BackboneHub
  x: number
  y: number
  labelOffsetX: number
  labelOffsetY: number
  visible: boolean
  allDown: boolean
  partialDown: boolean
  onlineCount: number
  isEndpoint: boolean
  isSelected: boolean
  hasTri: boolean
  hasIepl: boolean
  totalBps: number
  dots: Array<{ id: string; x: number; y: number; status: 'tri' | 'iepl' | 'ok' | 'down'; color?: string }>
}

interface ProjectedApexTag {
  x: number
  y: number
  visible: boolean
  profile: CarrierProfile
  latencyMs: number
  isFault: boolean
  cableLabel?: string
}

const GLOBE_RADIUS = 100

const HUB_TIMEZONES: Record<string, string> = {
  // Asia-Pacific & Oceania
  SZX: 'Asia/Shanghai', SHA: 'Asia/Shanghai', BJS: 'Asia/Shanghai', CTU: 'Asia/Shanghai',
  HKG: 'Asia/Hong_Kong', MFM: 'Asia/Macau', TPE: 'Asia/Taipei',
  TYO: 'Asia/Tokyo', OSA: 'Asia/Tokyo', ICN: 'Asia/Seoul',
  SIN: 'Asia/Singapore', KUL: 'Asia/Kuala_Lumpur', BKK: 'Asia/Bangkok',
  SGN: 'Asia/Ho_Chi_Minh', HAN: 'Asia/Ho_Chi_Minh', MNL: 'Asia/Manila', CGK: 'Asia/Jakarta',
  BOM: 'Asia/Kolkata', DEL: 'Asia/Kolkata', BLR: 'Asia/Kolkata', MAA: 'Asia/Kolkata',
  SYD: 'Australia/Sydney', MEL: 'Australia/Melbourne', PER: 'Australia/Perth', AKL: 'Pacific/Auckland',
  // Americas
  LAX: 'America/Los_Angeles', SJC: 'America/Los_Angeles', SEA: 'America/Los_Angeles',
  LAS: 'America/Los_Angeles', YVR: 'America/Vancouver', PHX: 'America/Phoenix',
  DEN: 'America/Denver', SLC: 'America/Denver', DAL: 'America/Chicago', ORD: 'America/Chicago',
  MEX: 'America/Mexico_City', BOG: 'America/Bogota', LIM: 'America/Lima',
  EWR: 'America/New_York', NYC: 'America/New_York', BOS: 'America/New_York',
  ATL: 'America/New_York', MIA: 'America/New_York', YYZ: 'America/Toronto', YUL: 'America/Toronto',
  SCL: 'America/Santiago', GRU: 'America/Sao_Paulo', EZE: 'America/Argentina/Buenos_Aires',
  // Europe
  LON: 'Europe/London', MAN: 'Europe/London', DUB: 'Europe/Dublin', LIS: 'Europe/Lisbon', KEF: 'Atlantic/Reykjavik',
  AMS: 'Europe/Amsterdam', PAR: 'Europe/Paris', RBX: 'Europe/Paris', MRS: 'Europe/Paris', SXB: 'Europe/Paris',
  BRU: 'Europe/Brussels', LUX: 'Europe/Luxembourg', FRA: 'Europe/Berlin', NUE: 'Europe/Berlin', BER: 'Europe/Berlin',
  ZRH: 'Europe/Zurich', MIL: 'Europe/Rome', MAD: 'Europe/Madrid', VIE: 'Europe/Vienna', PRG: 'Europe/Prague',
  WAW: 'Europe/Warsaw', BUD: 'Europe/Budapest', CPH: 'Europe/Copenhagen', OSL: 'Europe/Oslo', STO: 'Europe/Stockholm',
  HEL: 'Europe/Helsinki', TLL: 'Europe/Tallinn', RIX: 'Europe/Riga', VNO: 'Europe/Vilnius',
  OTP: 'Europe/Bucharest', SOF: 'Europe/Sofia', ATH: 'Europe/Athens', IEV: 'Europe/Kyiv',
  IST: 'Europe/Istanbul', MOW: 'Europe/Moscow', LED: 'Europe/Moscow', VVO: 'Asia/Vladivostok',
  // Middle East & Africa
  DXB: 'Asia/Dubai', BAH: 'Asia/Bahrain', RUH: 'Asia/Riyadh', DOH: 'Asia/Qatar', TLV: 'Asia/Jerusalem',
  CAI: 'Africa/Cairo', JNB: 'Africa/Johannesburg', CPT: 'Africa/Johannesburg', LOS: 'Africa/Lagos', NBO: 'Africa/Nairobi',
}

function formatHubLocalTime(code: string): string {
  const tz = HUB_TIMEZONES[code]
  if (!tz) return ''
  try {
    return new Intl.DateTimeFormat('zh-CN', {
      timeZone: tz,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(new Date())
  } catch {
    return ''
  }
}

const worldCountries50m = feature(
  world50m as unknown as Topology<{ countries: GeometryCollection }>,
  (world50m as unknown as Topology<{ countries: GeometryCollection }>).objects.countries,
) as unknown as FeatureCollection<Geometry>

const SAMPLED_AMBIENT = GLOBAL_SUBSEA_ATLAS.map((c) => ({
  ...c,
  samples: sampleSmoothCable(c.waypoints, 14),
}))

/** Convert [lon, lat] degrees to 3D Cartesian point on sphere of given radius (matching Three.js SphereGeometry UV convention). */
function latLonToVec3(lon: number, lat: number, radius: number): THREE.Vector3 {
  const phi = ((90 - lat) * Math.PI) / 180
  const theta = ((lon + 180) * Math.PI) / 180
  const x = -radius * Math.sin(phi) * Math.cos(theta)
  const z = radius * Math.sin(phi) * Math.sin(theta)
  const y = radius * Math.cos(phi)
  return new THREE.Vector3(x, y, z)
}

/** Offset a surface path sideways (staying on the sphere), tapering to 0 at both ends so parallel fibres converge into the cities. */
function offsetSurfacePath(pts: THREE.Vector3[], amount: number): THREE.Vector3[] {
  const n = pts.length
  if (n < 2) return pts
  const last = n - 1
  const cum = new Float64Array(n)
  for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + pts[i].distanceTo(pts[i - 1])
  const total = cum[last]
  const taperLen = Math.min(total * 0.08, 3.2)
  const tangent = new THREE.Vector3()
  const up = new THREE.Vector3()
  const side = new THREE.Vector3()
  return pts.map((pt, i) => {
    tangent.subVectors(pts[Math.min(last, i + 1)], pts[Math.max(0, i - 1)]).normalize()
    up.copy(pt).normalize()
    side.crossVectors(tangent, up)
    if (side.lengthSq() < 1e-8) return pt.clone()
    side.normalize()
    const d = Math.min(cum[i], total - cum[i])
    const x = taperLen > 0 ? Math.min(1, d / taperLen) : 1
    const taper = x * x * (3 - 2 * x)
    return pt.clone().addScaledVector(side, amount * taper).normalize().multiplyScalar(pt.length())
  })
}

/** Compute real-time sub-solar unit vector in Three.js sphere space from current UTC time & seasonal declination. */
function computeSunDirection(now = new Date()): THREE.Vector3 {
  const utcHours = now.getUTCHours() + now.getUTCMinutes() / 60 + now.getUTCSeconds() / 3600
  const sunLon = ((((12 - utcHours) * 15) + 540) % 360) - 180
  const startOfYear = Date.UTC(now.getUTCFullYear(), 0, 0)
  const dayOfYear = (now.getTime() - startOfYear) / 86400000
  const sunLat = 23.44 * Math.sin(((2 * Math.PI) / 365) * (dayOfYear - 81))
  return latLonToVec3(sunLon, sunLat, 1).normalize()
}

/** Cached silky radial bokeh dot texture so WebGL Points render as luminous round starlight orbs instead of hard squares. */
let cachedGlowDotTex: THREE.CanvasTexture | null = null
function getGlowDotTexture(): THREE.CanvasTexture {
  if (cachedGlowDotTex) return cachedGlowDotTex
  const c = document.createElement('canvas')
  c.width = 64
  c.height = 64
  const ctx = c.getContext('2d')!
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32)
  g.addColorStop(0, 'rgba(255, 255, 255, 1)')
  g.addColorStop(0.28, 'rgba(255, 255, 255, 0.82)')
  g.addColorStop(0.62, 'rgba(255, 255, 255, 0.22)')
  g.addColorStop(1, 'rgba(255, 255, 255, 0)')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, 64, 64)
  cachedGlowDotTex = new THREE.CanvasTexture(c)
  return cachedGlowDotTex
}

/** Real-world metropolitan centers for NASA Black Marble procedural golden city lights on the night hemisphere. */
const NIGHT_METROS: Array<[number, number, number]> = [
  // East Asia (Pearl River Delta, Yangtze, Bohai, Taiwan, Japan, Korea)
  [114.1, 22.4, 2.2], [113.3, 23.1, 1.9], [113.9, 22.9, 1.4], [121.5, 25.0, 1.7], [120.3, 22.6, 1.1],
  [121.5, 31.2, 2.4], [120.2, 30.3, 1.5], [118.8, 32.1, 1.3], [116.4, 39.9, 2.3], [117.2, 39.1, 1.5],
  [139.7, 35.7, 2.5], [135.5, 34.7, 2.0], [136.9, 35.2, 1.4], [130.4, 33.6, 1.1], [127.0, 37.6, 2.1],
  [129.1, 35.2, 1.2], [103.8, 1.35, 1.8], [100.5, 13.7, 1.5], [106.7, 10.8, 1.2], [121.0, 14.6, 1.4],
  [104.1, 30.6, 1.4], [114.3, 30.6, 1.4], [108.9, 34.3, 1.2], [123.4, 41.8, 1.1],
  // North America (SoCal, NorCal, PNW, Texas, East Coast)
  [-118.2, 34.0, 2.4], [-117.2, 32.7, 1.4], [-122.4, 37.7, 1.9], [-122.3, 47.6, 1.6], [-123.1, 49.3, 1.2],
  [-96.8, 32.8, 2.0], [-95.4, 29.8, 1.8], [-97.7, 30.3, 1.2], [-112.1, 33.4, 1.4], [-115.1, 36.2, 1.1],
  [-87.6, 41.9, 2.0], [-74.0, 40.7, 2.5], [-71.1, 42.4, 1.6], [-77.0, 38.9, 1.7], [-80.2, 25.8, 1.6],
  [-79.4, 43.7, 1.6], [-99.1, 19.4, 1.8],
  // Europe, Middle East, South Asia, Africa, Latin America & Oceania
  [-0.1, 51.5, 2.2], [-6.26, 53.35, 1.3], [2.35, 48.85, 2.1], [3.17, 50.69, 1.4], [5.37, 43.3, 1.3],
  [8.68, 50.11, 1.8], [4.9, 52.37, 1.8], [4.35, 50.85, 1.5], [13.4, 52.5, 1.7], [11.58, 48.14, 1.4],
  [8.54, 47.37, 1.4], [9.2, 45.5, 1.7], [12.5, 41.9, 1.5], [-3.7, 40.4, 1.6], [2.17, 41.39, 1.4], [-9.14, 38.72, 1.3],
  [18.07, 59.33, 1.4], [24.94, 60.17, 1.3], [12.57, 55.68, 1.3], [21.01, 52.23, 1.6], [16.37, 48.21, 1.4],
  [14.44, 50.08, 1.3], [26.1, 44.43, 1.3], [23.73, 37.98, 1.3], [28.98, 41.01, 1.9], [37.62, 55.76, 2.1],
  [31.24, 30.04, 1.9], [34.78, 32.09, 1.4], [46.68, 24.71, 1.6], [55.3, 25.2, 1.8],
  [72.88, 19.08, 2.2], [77.21, 28.61, 2.3], [77.59, 12.97, 1.8], [80.27, 13.08, 1.5], [88.36, 22.57, 1.7],
  [101.69, 3.14, 1.6], [106.85, -6.21, 1.9],
  [151.2, -33.9, 1.6], [145.0, -37.8, 1.5], [153.0, -27.5, 1.2], [115.86, -31.95, 1.1], [174.76, -36.85, 1.2],
  [-46.63, -23.55, 2.2], [-43.17, -22.91, 1.6], [-58.38, -34.6, 1.9], [-70.67, -33.45, 1.5], [-74.07, 4.71, 1.4], [-77.04, -12.05, 1.4],
  [28.05, -26.2, 1.6], [18.42, -33.92, 1.3], [3.38, 6.52, 1.6], [36.82, -1.29, 1.3], [-7.59, 33.57, 1.3],
]

/**
 * Bake 4K (4096×2048) Dual Day + Night (NASA Black Marble City Lights) Earth Textures + Ocean Specular Mask.
 */
let cachedEarthTextures: {
  dayMap: THREE.CanvasTexture
  nightMap: THREE.CanvasTexture
  specularMap: THREE.CanvasTexture
} | null = null

function getEarthTextures(): {
  dayMap: THREE.CanvasTexture
  nightMap: THREE.CanvasTexture
  specularMap: THREE.CanvasTexture
} {
  if (cachedEarthTextures) return cachedEarthTextures

  const W = 4096
  const H = 2048

  const drawBaseEarth = (mode: 'day' | 'night') => {
    const canvas = document.createElement('canvas')
    canvas.width = W
    canvas.height = H
    const ctx = canvas.getContext('2d')!

    const oceanGrad = ctx.createLinearGradient(0, 0, 0, H)
    if (mode === 'day') {
      oceanGrad.addColorStop(0, '#09182e')
      oceanGrad.addColorStop(0.25, '#0e2444')
      oceanGrad.addColorStop(0.5, '#122f56')
      oceanGrad.addColorStop(0.75, '#0e2444')
      oceanGrad.addColorStop(1, '#09182e')
    } else {
      oceanGrad.addColorStop(0, '#02060d')
      oceanGrad.addColorStop(0.5, '#040c18')
      oceanGrad.addColorStop(1, '#02060d')
    }
    ctx.fillStyle = oceanGrad
    ctx.fillRect(0, 0, W, H)

    // Subtle architectural graticules
    ctx.strokeStyle = mode === 'day' ? 'rgba(148, 210, 255, 0.055)' : 'rgba(110, 168, 230, 0.024)'
    ctx.lineWidth = 1
    for (let lon = -180; lon <= 180; lon += 15) {
      const x = ((lon + 180) / 360) * W
      ctx.beginPath()
      ctx.moveTo(x, 0)
      ctx.lineTo(x, H)
      ctx.stroke()
    }
    for (let lat = -75; lat <= 75; lat += 15) {
      const y = ((90 - lat) / 180) * H
      ctx.beginPath()
      ctx.moveTo(0, y)
      ctx.lineTo(W, y)
      ctx.stroke()
    }
    ctx.strokeStyle = mode === 'day' ? 'rgba(148, 210, 255, 0.1)' : 'rgba(110, 168, 230, 0.05)'
    ctx.beginPath()
    ctx.moveTo(0, H / 2)
    ctx.lineTo(W, H / 2)
    ctx.stroke()

    const proj = geoEquirectangular().scale(W / (2 * Math.PI)).translate([W / 2, H / 2])
    const pathGen = geoPath(proj, ctx)

    const landGrad = ctx.createLinearGradient(0, 0, 0, H)
    if (mode === 'day') {
      landGrad.addColorStop(0, '#2c415c')
      landGrad.addColorStop(0.3, '#375170')
      landGrad.addColorStop(0.5, '#3e5b7d')
      landGrad.addColorStop(0.7, '#375170')
      landGrad.addColorStop(1, '#2c415c')
    } else {
      landGrad.addColorStop(0, '#101926')
      landGrad.addColorStop(0.5, '#152233')
      landGrad.addColorStop(1, '#101926')
    }

    ctx.save()
    ctx.beginPath()
    pathGen(worldCountries50m)
    ctx.fillStyle = landGrad
    ctx.fill()

    // Clip inside continents for micro-grain + (night mode) NASA Black Marble urban light clusters
    ctx.clip()
    const grainSize = 128
    const grainCanvas = document.createElement('canvas')
    grainCanvas.width = grainSize
    grainCanvas.height = grainSize
    const gctx = grainCanvas.getContext('2d')!
    const gImg = gctx.createImageData(grainSize, grainSize)
    let seed = 1337
    for (let i = 0; i < gImg.data.length; i += 4) {
      seed = (seed * 1664525 + 1013904223) >>> 0
      const v = (seed >>> 24) & 255
      gImg.data[i] = 175
      gImg.data[i + 1] = 208
      gImg.data[i + 2] = 240
      gImg.data[i + 3] = v > 150 ? (mode === 'day' ? 14 : 7) : 0
    }
    gctx.putImageData(gImg, 0, 0)
    const pattern = ctx.createPattern(grainCanvas, 'repeat')
    if (pattern) {
      ctx.fillStyle = pattern
      ctx.fillRect(0, 0, W, H)
    }

    if (mode === 'night') {
      // NASA Black Marble style warm golden metropolitan light bokeh + urban scatter strictly clipped to land
      let rSeed = 42071
      const nextRand = () => {
        rSeed = (rSeed * 1664525 + 1013904223) >>> 0
        return (rSeed >>> 8) / 16777216
      }
      ctx.globalCompositeOperation = 'lighter'
      for (const [lon, lat, weight] of NIGHT_METROS) {
        const px = ((lon + 180) / 360) * W
        const py = ((90 - lat) / 180) * H
        const haloR = 20 * weight
        const g = ctx.createRadialGradient(px, py, 0.5, px, py, haloR)
        g.addColorStop(0, 'rgba(255, 224, 148, 0.85)')
        g.addColorStop(0.28, 'rgba(245, 178, 72, 0.36)')
        g.addColorStop(0.65, 'rgba(217, 119, 6, 0.09)')
        g.addColorStop(1, 'rgba(0, 0, 0, 0)')
        ctx.fillStyle = g
        ctx.beginPath()
        ctx.arc(px, py, haloR, 0, Math.PI * 2)
        ctx.fill()

        // Scattered warm micro-pinpoint urban lights around each metro
        const dots = Math.round(14 * weight)
        for (let k = 0; k < dots; k++) {
          const ang = nextRand() * Math.PI * 2
          const dist = Math.pow(nextRand(), 0.7) * haloR * 1.15
          const dx = px + Math.cos(ang) * dist
          const dy = py + Math.sin(ang) * dist * 0.72
          const r = 0.9 + nextRand() * 1.7
          ctx.fillStyle = k % 3 === 0 ? 'rgba(254, 243, 199, 0.78)' : 'rgba(251, 191, 36, 0.55)'
          ctx.beginPath()
          ctx.arc(dx, dy, r, 0, Math.PI * 2)
          ctx.fill()
        }
      }
      for (const hub of GLOBAL_HUB_DOTS) {
        const [lon, lat] = hub.coords
        const px = ((lon + 180) / 360) * W
        const py = ((90 - lat) / 180) * H
        const g = ctx.createRadialGradient(px, py, 0.5, px, py, 16)
        g.addColorStop(0, 'rgba(253, 224, 138, 0.52)')
        g.addColorStop(1, 'rgba(0, 0, 0, 0)')
        ctx.fillStyle = g
        ctx.beginPath()
        ctx.arc(px, py, 16, 0, Math.PI * 2)
        ctx.fill()
      }
      ctx.globalCompositeOperation = 'source-over'
    }
    ctx.restore()

    // Crisp luminous coastlines
    ctx.strokeStyle = mode === 'day' ? 'rgba(165, 218, 252, 0.44)' : 'rgba(120, 178, 228, 0.28)'
    ctx.lineWidth = 1.25
    ctx.lineJoin = 'round'
    ctx.beginPath()
    pathGen(worldCountries50m)
    ctx.stroke()

    const tex = new THREE.CanvasTexture(canvas)
    tex.colorSpace = THREE.SRGBColorSpace
    tex.anisotropy = 8
    return tex
  }

  const dayMap = drawBaseEarth('day')
  const nightMap = drawBaseEarth('night')

  // Specular Map (Ocean = soft satin sheen, Land = matte)
  const specCanvas = document.createElement('canvas')
  specCanvas.width = 1024
  specCanvas.height = 512
  const sctx = specCanvas.getContext('2d')!
  sctx.fillStyle = '#556c86'
  sctx.fillRect(0, 0, 1024, 512)
  const sProj = geoEquirectangular().scale(1024 / (2 * Math.PI)).translate([512, 256])
  sctx.fillStyle = '#05070b'
  sctx.beginPath()
  geoPath(sProj, sctx)(worldCountries50m)
  sctx.fill()
  const specularMap = new THREE.CanvasTexture(specCanvas)

  cachedEarthTextures = { dayMap, nightMap, specularMap }
  return cachedEarthTextures
}

/**
 * Pure Spherical Great-Circle SLERP Arch (used for visitor route & member overlay hops).
 */
/**
 * A probe line's path: the great circle between the probe target and the node,
 * raised in a plain sine bump whose height is ~9% of its length. It leaves and
 * meets the ground at ~16°, so close up it lands on the markers instead of
 * dropping in steeply beside them. Null when both ends are in one city.
 */
function buildProbeArc(from: [number, number], to: [number, number]): THREE.Vector3[] | null {
  const u0 = latLonToVec3(from[0], from[1], 1).normalize()
  const u1 = latLonToVec3(to[0], to[1], 1).normalize()
  const omega = Math.acos(Math.max(-0.9999, Math.min(0.9999, u0.dot(u1))))
  if (omega < 0.006) return null // < ~40 km
  const sinOmega = Math.sin(omega)
  const peak = Math.min(16, omega * GLOBE_RADIUS * 0.09)
  const n = Math.max(16, Math.min(96, Math.round(omega * 90)))
  const pts: THREE.Vector3[] = []
  for (let i = 0; i <= n; i++) {
    const t = i / n
    const dir = u0.clone().multiplyScalar(Math.sin((1 - t) * omega) / sinOmega)
      .addScaledVector(u1, Math.sin(t * omega) / sinOmega)
      .normalize()
    pts.push(dir.multiplyScalar(GLOBE_RADIUS + 0.4 + peak * Math.sin(Math.PI * t)))
  }
  return pts
}

function buildGreatCircleArc(
  fromCoords: [number, number],
  toCoords: [number, number],
  segments = 72,
  liftScale = 1.0,
): { points3d: THREE.Vector3[]; surface3d: THREE.Vector3[]; apex3d: THREE.Vector3; angleRad: number } {
  const u0 = latLonToVec3(fromCoords[0], fromCoords[1], 1).normalize()
  const u1 = latLonToVec3(toCoords[0], toCoords[1], 1).normalize()
  const dot = Math.max(-0.9999, Math.min(0.9999, u0.dot(u1)))
  const omega = Math.acos(dot)
  const sinOmega = Math.sin(omega)

  // Graceful 3D arch elevation proportional to spherical angular span
  const archHeight = Math.min(34, (4.8 + Math.pow(omega / Math.PI, 0.85) * 34) * liftScale)
  const points3d: THREE.Vector3[] = []
  const surface3d: THREE.Vector3[] = []

  for (let i = 0; i <= segments; i++) {
    const t = i / segments
    const dir = sinOmega < 1e-4
      ? u0.clone().lerp(u1, t).normalize()
      : u0.clone().multiplyScalar(Math.sin((1 - t) * omega) / sinOmega)
        .addScaledVector(u1, Math.sin(t * omega) / sinOmega)
        .normalize()

    const elevation = archHeight * Math.pow(Math.sin(Math.PI * t), 0.82)
    points3d.push(dir.clone().multiplyScalar(GLOBE_RADIUS + 0.35 + elevation))
    surface3d.push(dir.clone().multiplyScalar(GLOBE_RADIUS + 0.28))
  }

  return {
    points3d,
    surface3d,
    apex3d: points3d[Math.floor(segments / 2)],
    angleRad: omega,
  }
}

/**
 * Custom GLSL Volumetric Gradient Optical Beam Shader (Stripe / GitHub / Apple Keynote aesthetic):
 * - Smooth 3-stop color gradient along the arch (e.g. Cyan -> Iris Violet -> Champagne Gold)
 * - Radial soft-core Fresnel tube shading (bright incandescent center, feathered glowing edge)
 * - Tapered endpoint fade-in/out + silky shooting-star light packets gliding at 60fps
 */
function createFlowingArcMaterial(
  colorStartHex: number,
  options: {
    colorMidHex?: number
    colorEndHex?: number
    baseOpacity: number
    pulseStrength: number
    speed: number
    phase: number
    direction?: number
    dashed?: boolean
    softHalo?: boolean
  },
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uColorStart: { value: new THREE.Color(colorStartHex) },
      uColorMid: { value: new THREE.Color(options.colorMidHex ?? colorStartHex) },
      uColorEnd: { value: new THREE.Color(options.colorEndHex ?? colorStartHex) },
      uBaseOpacity: { value: options.baseOpacity },
      uPulseStrength: { value: options.pulseStrength },
      uSpeed: { value: options.speed },
      uPhase: { value: options.phase },
      uDir: { value: options.direction ?? 1.0 },
      uDashed: { value: options.dashed ? 1.0 : 0.0 },
      uSoftHalo: { value: options.softHalo ? 1.0 : 0.0 },
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewDir;
      void main() {
        vUv = uv;
        vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
        vNormalView = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uColorStart;
      uniform vec3 uColorMid;
      uniform vec3 uColorEnd;
      uniform float uBaseOpacity;
      uniform float uPulseStrength;
      uniform float uSpeed;
      uniform float uPhase;
      uniform float uDir;
      uniform float uDashed;
      uniform float uSoftHalo;
      varying vec2 vUv;
      varying vec3 vNormalView;
      varying vec3 vViewDir;

      void main() {
        float t = vUv.x;
        // Graceful taper at both endpoints so beams emerge seamlessly from city beacons
        float endFade = smoothstep(0.0, 0.08, t) * smoothstep(1.0, 0.92, t);
        // Volumetric tube radial falloff: incandescent core, feathered glowing rim
        float ndv = abs(dot(normalize(vNormalView), normalize(vViewDir)));
        float radial = uSoftHalo > 0.5 ? pow(ndv, 2.2) : mix(0.45, 1.0, pow(ndv, 0.9));

        // 3-stop smooth gradient along the arch span
        vec3 baseCol = t < 0.5
          ? mix(uColorStart, uColorMid, t * 2.0)
          : mix(uColorMid, uColorEnd, (t - 0.5) * 2.0);

        if (uDashed > 0.5) {
          float dash = smoothstep(0.38, 0.52, fract(t * 24.0 - uTime * 0.25));
          gl_FragColor = vec4(baseCol, uBaseOpacity * endFade * radial * dash);
          return;
        }

        // Two staggered silky comet packets with luminous white-tinted head + long exponential tail
        float head1 = fract(uPhase + uTime * uSpeed * uDir);
        float head2 = fract(head1 + 0.5);

        float d1 = fract((head1 - t) * uDir);
        float d2 = fract((head2 - t) * uDir);

        float tail1 = exp(-d1 * 9.5) * smoothstep(0.0, 0.018, d1);
        float tail2 = exp(-d2 * 11.5) * smoothstep(0.0, 0.018, d2) * 0.65;
        float pulse = clamp((tail1 + tail2) * uPulseStrength, 0.0, 1.35);

        vec3 col = mix(baseCol, vec3(0.97, 0.99, 1.0), clamp(pulse * 0.62, 0.0, 0.85));
        float alpha = (uBaseOpacity + pulse * (uSoftHalo > 0.5 ? 0.45 : 0.88)) * endFade * radial;
        gl_FragColor = vec4(col, clamp(alpha, 0.0, 1.0));
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  })
}

/** Build AoBoBo-style precision ring-dot geometry inside a city cluster marker (1..12 exact server dots!). */
function computeClusterDots(
  stations: BackboneStation[],
  cutIds: ReadonlySet<string>,
): Array<{ id: string; x: number; y: number; status: 'tri' | 'iepl' | 'ok' | 'down'; color?: string }> {
  const real = stations.filter((s) => !s.virtual)
  const list = real.length > 0 ? real : stations
  // monitor 主题：点的颜色 = 这台的实测延迟色阶，离线为红
  const dotStatus = (s: BackboneStation): 'tri' | 'iepl' | 'ok' | 'down' => {
    if (!s.online || cutIds.has(s.id)) return 'down'
    return 'ok'
  }
  void resolveStationCarrier
  const colorOf = (s: BackboneStation) => (s.virtual ? undefined : latencyCss(s.pingMs, s.online && !cutIds.has(s.id)))

  if (list.length <= 1) {
    return list.map((s) => ({ id: s.id, x: 0, y: 0, status: dotStatus(s), color: colorOf(s) }))
  }

  // Sort relays first so inner/top dots highlight core gateways
  const sorted = [...list].sort((a, b) => Number(b.category === 'relay') - Number(a.category === 'relay'))
  if (sorted.length > 6) {
    // Center dot + crisp concentric outer ring (exact AoBoBo cluster pattern for LAX 11 servers!)
    const ring = sorted.slice(1)
    const radius = 11.5
    return [
      { id: sorted[0].id, x: 0, y: 0, status: dotStatus(sorted[0]), color: colorOf(sorted[0]) },
      ...ring.map((s, i) => {
        const angle = (Math.PI * 2 * i) / ring.length - Math.PI / 2
        return {
          id: s.id,
          x: Math.round(Math.cos(angle) * radius * 10) / 10,
          y: Math.round(Math.sin(angle) * radius * 10) / 10,
          status: dotStatus(s),
          color: colorOf(s),
        }
      }),
    ]
  }

  const radius = sorted.length === 2 ? 5.2 : sorted.length <= 4 ? 7.2 : 9.2
  return sorted.map((s, i) => {
    const angle = (Math.PI * 2 * i) / sorted.length - Math.PI / 2
    return {
      id: s.id,
      x: Math.round(Math.cos(angle) * radius * 10) / 10,
      y: Math.round(Math.sin(angle) * radius * 10) / 10,
      status: dotStatus(s),
      color: colorOf(s),
    }
  })
}

export function BackboneGlobe3D({
  graph,
  route,
  forwardChains,
  zoom,
  resetSignal,
  focusTarget,
  showAllFlow,
  autoOrbit,
  horizonTilt,
  cutIds,
  hoveredFiberId,
  hoveredStationId,
  selectedHubCode,
  onZoomChange,
  onSelectStation,
  onSelectHub,
  onHoverFiber,
  onToggleCut,
  onDoubleClickHub,
  onUserInteract,
  onWebGLUnavailable,
}: BackboneGlobe3DProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const markerElsRef = useRef<Map<string, HTMLDivElement>>(new Map())
  const apexElRef = useRef<HTMLDivElement | null>(null)
  const visitorPinElsRef = useRef<Map<string, HTMLDivElement>>(new Map())
  // Where the latency lines start (the probe targets), pinned on the globe each frame
  const probeTargetList = useMemo<ProbeTarget[]>(
    () => (MONITOR_LINKS ? probeTargets(buildProbeLinks(graph.stations, pickLatencyRows)) : []),
    [graph],
  )
  const probeTargetsRef = useRef<ProbeTarget[]>([])
  probeTargetsRef.current = probeTargetList
  const probeTargetElsRef = useRef<Map<string, HTMLDivElement>>(new Map())
  const leaderSvgRef = useRef<SVGSVGElement | null>(null)
  const [markers, setMarkers] = useState<ProjectedMarker[]>([])
  const [apexTag, setApexTag] = useState<ProjectedApexTag | null>(null)
  const [hoveredHubCode, setHoveredHubCode] = useState<string | null>(null)
  const [lens, setLens] = useState<BackboneGlobeLens>(() => {
    try {
      const q = new URLSearchParams(window.location.search).get('lens')
      if (q === 'visitor' || q === 'china') return 'visitor'
      if (q === 'heatmap' || q === 'routing') return q
    } catch {
      // ignore
    }
    return 'routing'
  })
  const [visitorTelemetry, setVisitorTelemetry] = useState<LiveVisitorTelemetry | null>(null)
  const [directProbe, setDirectProbe] = useState<DirectOriginProbe>({ status: 'disabled' })
  const [visitorLoading, setVisitorLoading] = useState(false)
  const [visitorError, setVisitorError] = useState<string | null>(null)
  // Privacy-by-default: zero third-party probe unless visitor explicitly opts in; own IP masked by default
  const [dualProbeEnabled, setDualProbeEnabled] = useState(false)
  const [maskOwnIp, setMaskOwnIp] = useState(true)
  const [visitorPanelCollapsed, setVisitorPanelCollapsed] = useState(false)
  const [adminMembers, setAdminMembers] = useState<AdminMemberActivityPayload | null>(null)
  const [adminMembersLoading, setAdminMembersLoading] = useState(false)
  const [visitorSubTab, setVisitorSubTab] = useState<'self' | 'members'>(() => {
    try {
      const t = new URLSearchParams(window.location.search).get('tab')
      if (t === 'members') return 'members'
    } catch {
      /* ignore */
    }
    return 'self'
  })
  const [includeSelfMembers, setIncludeSelfMembers] = useState(false)
  const [selectedMemberUser, setSelectedMemberUser] = useState<string | null>(null)
  const [dayNight, setDayNight] = useState(true)
  const [mapStyle, setMapStyle] = useState<GlobeMapStyle>(() => readStoredGlobeMapStyle())
  const linkStyle = useMemo<'trunk' | 'flow'>(() => {
    try {
      return new URLSearchParams(window.location.search).get('links') === 'trunk' ? 'trunk' : 'flow'
    } catch {
      return 'flow'
    }
  }, [])
  const flowRef = useRef<FlowSystem | null>(null)
  const earthMatRef = useRef<THREE.ShaderMaterial | null>(null)
  const tileMgrRef = useRef<GlobeTileManager | null>(null)

  useEffect(() => {
    tileMgrRef.current?.setStyle(mapStyle)
    try {
      localStorage.setItem(GLOBE_STYLE_STORAGE_KEY, mapStyle)
    } catch {
      /* ignore storage errors */
    }
  }, [mapStyle])

  useEffect(() => {
    tileMgrRef.current?.setDayNight(dayNight)
  }, [dayNight])

  const visitorAnalysis: VisitorRouteAnalysis | null = useMemo(
    () => (visitorTelemetry ? analyzeVisitorRoute(visitorTelemetry, directProbe, graph, forwardChains) : null),
    [visitorTelemetry, directProbe, graph, forwardChains],
  )

  const memberOverlay: MemberGlobeOverlay | null = useMemo(() => {
    if (!adminMembers || visitorSubTab !== 'members') return null
    return buildMemberGlobeOverlay(adminMembers.members, selectedMemberUser, graph)
  }, [adminMembers, visitorSubTab, selectedMemberUser, graph])

  const fetchAdminMembers = useCallback(async (includeSelf: boolean) => {
    setAdminMembersLoading(true)
    try {
      const qs = includeSelf ? '?include_self=1' : ''
      const resp = await fetch(`/api/member-activity${qs}`, {
        credentials: 'same-origin',
        cache: 'no-store',
      })
      if (!resp.ok) {
        setAdminMembers(null)
        setVisitorSubTab('self')
        return
      }
      const payload = (await resp.json()) as AdminMemberActivityPayload
      if (payload && Array.isArray(payload.members)) {
        setAdminMembers(payload)
      }
    } catch {
      setAdminMembers(null)
      setVisitorSubTab('self')
    } finally {
      setAdminMembersLoading(false)
    }
  }, [])

  const runVisitorDetection = useCallback(
    async (forceRefresh = false, autoFrame = true) => {
      setVisitorLoading(true)
      setVisitorError(null)
      const res = await fetchLiveVisitorBundle({ includeDirectProbe: dualProbeEnabled, forceRefresh })
      setVisitorTelemetry(res.visitor)
      setDirectProbe(res.direct)
      setVisitorError(res.error)
      setVisitorLoading(false)

      if (autoFrame && res.visitor) {
        const analysis = analyzeVisitorRoute(res.visitor, res.direct, graph, forwardChains)
        const pts = analysis.hops.map((h) => h.coords)
        if (pts.length > 0) {
          // Circular longitude mean so trans-Pacific corridors (e.g. +121°E <-> -122°W) frame the Pacific, not Africa!
          let sinSum = 0
          let cosSum = 0
          for (const p of pts) {
            const rad = (p[0] * Math.PI) / 180
            sinSum += Math.sin(rad)
            cosSum += Math.cos(rad)
          }
          const avgLon = (Math.atan2(sinSum, cosSum) * 180) / Math.PI
          const avgLat = pts.reduce((acc, p) => acc + p[1], 0) / pts.length
          const maxSpan = pts.reduce((mx, p) => {
            const dLon = Math.abs((((p[0] - avgLon + 540) % 360) - 180))
            return Math.max(mx, Math.hypot(dLon, p[1] - avgLat))
          }, 0)
          camStateRef.current.targetLon = avgLon + (maxSpan < 14 ? 10 : 12)
          camStateRef.current.targetLat = Math.max(-52, Math.min(52, avgLat + 2))
          if (maxSpan < 14) camStateRef.current.targetZoom = Math.max(camStateRef.current.targetZoom, 1.55)
          camStateRef.current.velLon = 0
          camStateRef.current.velLat = 0
        }
      }
    },
    [dualProbeEnabled, graph, forwardChains],
  )

  // Auto-detect real visitor IP & route immediately when entering 'visitor' lens (or toggling opt-in dual probe)
  useEffect(() => {
    if (lens !== 'visitor') return
    let cancelled = false
    setVisitorLoading(true)
    setVisitorError(null)
    fetchLiveVisitorBundle({ includeDirectProbe: dualProbeEnabled, forceRefresh: false }).then((res) => {
      if (cancelled) return
      setVisitorTelemetry(res.visitor)
      setDirectProbe(res.direct)
      setVisitorError(res.error)
      setVisitorLoading(false)
      if (res.visitor) {
        const analysis = analyzeVisitorRoute(res.visitor, res.direct, graph, forwardChains)
        const pts = analysis.hops.map((h) => h.coords)
        if (pts.length > 0) {
          let sinSum = 0
          let cosSum = 0
          for (const p of pts) {
            const rad = (p[0] * Math.PI) / 180
            sinSum += Math.sin(rad)
            cosSum += Math.cos(rad)
          }
          const avgLon = (Math.atan2(sinSum, cosSum) * 180) / Math.PI
          const avgLat = pts.reduce((acc, p) => acc + p[1], 0) / pts.length
          const maxSpan = pts.reduce((mx, p) => {
            const dLon = Math.abs((((p[0] - avgLon + 540) % 360) - 180))
            return Math.max(mx, Math.hypot(dLon, p[1] - avgLat))
          }, 0)
          camStateRef.current.targetLon = avgLon + (maxSpan < 14 ? 10 : 12)
          camStateRef.current.targetLat = Math.max(-52, Math.min(52, avgLat + 2))
          if (maxSpan < 14) camStateRef.current.targetZoom = Math.max(camStateRef.current.targetZoom, 1.55)
          camStateRef.current.velLon = 0
          camStateRef.current.velLat = 0
        }
      }
    })
    return () => {
      cancelled = true
    }
  }, [lens, dualProbeEnabled])

  // Silently probe admin-only member activity endpoint when entering 'visitor' lens (401/404 for public visitors)
  useEffect(() => {
    if (lens !== 'visitor') return
    void fetchAdminMembers(includeSelfMembers)
  }, [lens, includeSelfMembers, fetchAdminMembers])
  const particleStreamRef = useRef<{
    points: THREE.Points
    posAttr: THREE.BufferAttribute
    items: Array<{ curvePts: THREE.Vector3[]; speed: number; phase: number; dir: number }>
  } | null>(null)
  const pulseRingsRef = useRef<Array<{ mesh: THREE.Mesh; baseScale: number; phase: number; speed: number }>>([])
  const clsMarkersRef = useRef<THREE.Mesh[]>([])

  const fleetDefaultCenter = useMemo(() => computeFleetDefaultCenter(graph.hubs), [graph.hubs])
  const hasCenteredFleetRef = useRef(graph.realStationCount > 0)

  const initialViewOverride = useMemo(() => {
    try {
      const sp = new URLSearchParams(window.location.search)
      const lon = sp.get('lon')
      const lat = sp.get('lat')
      const z = sp.get('zoom')
      return {
        lon: lon !== null && Number.isFinite(Number(lon)) ? Number(lon) : null,
        lat: lat !== null && Number.isFinite(Number(lat)) ? Number(lat) : null,
        zoom: z !== null && Number.isFinite(Number(z)) ? clampBackboneZoom(Number(z), BACKBONE_3D_ZOOM_MAX) : null,
      }
    } catch {
      return { lon: null, lat: null, zoom: null }
    }
  }, [])

  const camStateRef = useRef({
    lon: initialViewOverride.lon ?? (focusTarget ? focusTarget.coords[0] : fleetDefaultCenter[0]),
    lat:
      initialViewOverride.lat ??
      (focusTarget ? Math.max(-62, Math.min(62, focusTarget.coords[1])) : fleetDefaultCenter[1]),
    targetLon: null as number | null,
    targetLat: null as number | null,
    velLon: 0,
    velLat: 0,
    zoom: initialViewOverride.zoom ?? zoom,
    targetZoom: initialViewOverride.zoom ?? zoom,
    tilt: horizonTilt ? 1 : 0,
    targetTilt: horizonTilt ? 1 : 0,
  })
  const dragRef = useRef<{
    pointerId: number
    lastX: number
    lastY: number
    startX: number
    startY: number
    lastMoveTs: number
    moved: boolean
  } | null>(null)
  const lastReportedZoomRef = useRef(zoom)
  const suppressClickUntilRef = useRef(0)
  const onZoomChangeRef = useRef(onZoomChange)
  onZoomChangeRef.current = onZoomChange
  const onSelectStationRef = useRef(onSelectStation)
  onSelectStationRef.current = onSelectStation
  const onSelectHubRef = useRef(onSelectHub)
  onSelectHubRef.current = onSelectHub
  const onHoverFiberRef = useRef(onHoverFiber)
  onHoverFiberRef.current = onHoverFiber
  const onToggleCutRef = useRef(onToggleCut)
  onToggleCutRef.current = onToggleCut
  const onUserInteractRef = useRef(onUserInteract)
  onUserInteractRef.current = onUserInteract
  const onWebGLUnavailableRef = useRef(onWebGLUnavailable)
  onWebGLUnavailableRef.current = onWebGLUnavailable

  useEffect(() => {
    // Ignore echoed rounded zoom from our own wheel events so trackpad smooth scroll never stutters backward!
    if (Math.abs(zoom - lastReportedZoomRef.current) > 0.005) {
      camStateRef.current.targetZoom = zoom
      lastReportedZoomRef.current = zoom
    }
  }, [zoom])

  useEffect(() => {
    camStateRef.current.targetTilt = horizonTilt ? 1 : 0
  }, [horizonTilt])

  useEffect(() => {
    if (
      !hasCenteredFleetRef.current &&
      graph.realStationCount > 0 &&
      !focusTarget &&
      initialViewOverride.lon === null &&
      initialViewOverride.lat === null
    ) {
      hasCenteredFleetRef.current = true
      camStateRef.current.targetLon = fleetDefaultCenter[0]
      camStateRef.current.targetLat = fleetDefaultCenter[1]
    }
  }, [graph.realStationCount, fleetDefaultCenter, focusTarget, initialViewOverride.lon, initialViewOverride.lat])

  const prevResetSignalRef = useRef(resetSignal)
  useEffect(() => {
    if (resetSignal === prevResetSignalRef.current) return
    prevResetSignalRef.current = resetSignal
    camStateRef.current.targetLon = fleetDefaultCenter[0]
    camStateRef.current.targetLat = fleetDefaultCenter[1]
    camStateRef.current.velLon = 0
    camStateRef.current.velLat = 0
  }, [resetSignal, fleetDefaultCenter])

  useEffect(() => {
    if (!focusTarget) return
    camStateRef.current.targetLon = focusTarget.coords[0]
    camStateRef.current.targetLat = Math.max(-62, Math.min(62, focusTarget.coords[1]))
    camStateRef.current.velLon = 0
    camStateRef.current.velLat = 0
    if (focusTarget.zoom !== undefined) {
      const clamped = clampBackboneZoom(focusTarget.zoom, BACKBONE_3D_ZOOM_MAX)
      camStateRef.current.targetZoom = clamped
      lastReportedZoomRef.current = Math.round(clamped * 100) / 100
      onZoomChangeRef.current(lastReportedZoomRef.current)
    }
  }, [focusTarget])

  // Pre-compute deduplicated inter-hub sculptural great-circle SLERP arches (strictly 1 clean corridor per city-pair!)
  const fleetCurves = useMemo(() => {
    const groups = new Map<string, BackboneFiber[]>()
    for (const fiber of graph.fibers) {
      const f = graph.stationMap.get(fiber.fromId)
      const t = graph.stationMap.get(fiber.toId)
      if (!f || !t || f.code === t.code) continue
      const key = [f.code, t.code].sort().join('--')
      const list = groups.get(key) ?? []
      list.push(fiber)
      groups.set(key, list)
    }

    const tierRank = (kind: CarrierProfile['kind']) =>
      kind === 'iepl' ? 4 : kind === 'tri-premium' ? 3 : kind === 'cn2' || kind === '9929' || kind === 'cmin2' ? 2 : 1

    const out: Array<{
      corridorKey: string
      fromCode: string
      toCode: string
      fiber: BackboneFiber
      allFiberIds: Set<string>
      allStationIds: Set<string>
      profile: CarrierProfile
      points3d: THREE.Vector3[]
      apex3d: THREE.Vector3
      surface3d: THREE.Vector3[]
      realSurface3d: THREE.Vector3[]
      realWaypoints: [number, number][]
      realMid3d: THREE.Vector3
      realCableLabel: string
      hasRealChain: boolean
      allOffline: boolean
    }> = []

    for (const [corridorKey, peers] of groups.entries()) {
      // Pick the single highest-priority representative fiber for this city-pair corridor
      const scored = peers.map((fib) => {
        const f = graph.stationMap.get(fib.fromId)
        const t = graph.stationMap.get(fib.toId)
        const prof = resolveFiberCarrier(fib, f, t)
        const activeScore = route.activeFiberIds.has(fib.id) ? 1000 : 0
        const healthyScore = fib.healthy ? 100 : 0
        const chainScore = fib.chainNames.length > 0 ? 40 : 0
        const score = activeScore + healthyScore + chainScore + tierRank(prof.kind) * 10 - fib.latencyMs * 0.01
        return { fib, prof, f, t, score }
      }).sort((a, b) => b.score - a.score)

      const best = scored[0]
      if (!best || !best.f || !best.t) continue
      const fHub = graph.hubMap.get(best.f.code)
      const tHub = graph.hubMap.get(best.t.code)
      if (!fHub || !tHub) continue

      // Keep active hero trans-Pacific arch proudest on top; secondary long-haul corridors nest gracefully beneath it
      const isActiveCorridor = peers.some((p) => route.activeFiberIds.has(p.id))
      const liftScale = best.fib.distanceKm > 7000
        ? (isActiveCorridor ? 1.06 : 0.84)
        : best.fib.distanceKm < 1200
          ? 0.88
          : 0.96
      const { points3d, surface3d, apex3d } = buildGreatCircleArc(fHub.coords, tHub.coords, 72, liftScale)
      const realWaypoints = buildRealisticCorridorWaypoints(fHub.coords, tHub.coords)
      const realisticSamples = sampleSmoothCable(realWaypoints, 16)
      const realSurface3d = realisticSamples.map(([lon, lat]) => latLonToVec3(lon, lat, GLOBE_RADIUS + 0.22))
      // Compute true physical arc-length 50% midpoint so ocean cable pills sit cleanly in open ocean, never over coastal cities!
      let realMid3d = realSurface3d[Math.floor(realSurface3d.length / 2)] ?? apex3d
      if (realSurface3d.length >= 2) {
        let totalLen = 0
        for (let i = 1; i < realSurface3d.length; i++) totalLen += realSurface3d[i].distanceTo(realSurface3d[i - 1])
        const halfLen = totalLen * 0.5
        let acc = 0
        for (let i = 1; i < realSurface3d.length; i++) {
          const seg = realSurface3d[i].distanceTo(realSurface3d[i - 1])
          if (acc + seg >= halfLen) {
            const frac = seg > 1e-5 ? (halfLen - acc) / seg : 0
            realMid3d = realSurface3d[i - 1].clone().lerp(realSurface3d[i], frac)
            break
          }
          acc += seg
        }
      }
      const realCableLabel = inferSubseaCableLabel(fHub.coords, tHub.coords)

      const allFiberIds = new Set<string>()
      const allStationIds = new Set<string>()
      let hasRealChain = false
      let anyHealthy = false
      for (const p of peers) {
        allFiberIds.add(p.id)
        allStationIds.add(p.fromId)
        allStationIds.add(p.toId)
        if (p.chainNames.length > 0) hasRealChain = true
        if (p.healthy) anyHealthy = true
      }

      out.push({
        corridorKey,
        fromCode: best.f.code,
        toCode: best.t.code,
        fiber: best.fib,
        allFiberIds,
        allStationIds,
        profile: best.prof,
        points3d,
        apex3d,
        surface3d,
        realSurface3d,
        realWaypoints,
        realMid3d,
        realCableLabel,
        hasRealChain,
        allOffline: !anyHealthy,
      })
    }
    return out
  }, [graph.fibers, graph.stationMap, graph.hubMap, route.activeFiberIds])

  const latestRef = useRef({
    graph,
    route,
    showAllFlow,
    autoOrbit,
    cutIds,
    hoveredFiberId,
    hoveredStationId,
    selectedHubCode,
    hoveredHubCode,
    fleetCurves,
    lens,
    dayNight,
    visitorAnalysis,
    visitorSubTab,
    visitorPanelCollapsed,
    memberOverlay,
  })
  latestRef.current = {
    graph,
    route,
    showAllFlow,
    autoOrbit,
    cutIds,
    hoveredFiberId,
    hoveredStationId,
    selectedHubCode,
    hoveredHubCode,
    fleetCurves,
    lens,
    dayNight,
    visitorAnalysis,
    visitorSubTab,
    visitorPanelCollapsed,
    memberOverlay,
  }

  const dynamicGroupRef = useRef<THREE.Group | null>(null)
  const shaderMatsRef = useRef<THREE.ShaderMaterial[]>([])
  const raycastLinesRef = useRef<Array<{ line: THREE.Line; fiberId: string }>>([])

  // Rebuild Stripe/GitHub-grade Volumetric Great-Circle Optical Arches & Clean Surface Beacon Rings
  const rebuildDynamicGeometry = () => {
    const group = dynamicGroupRef.current
    if (!group) return
    while (group.children.length > 0) {
      const child = group.children[0]
      group.remove(child)
      child.traverse((obj) => {
        const m = obj as THREE.Mesh
        if (m.geometry) m.geometry.dispose()
        if (m.material) {
          if (Array.isArray(m.material)) m.material.forEach((mat) => mat.dispose())
          else m.material.dispose()
        }
      })
    }

    const {
      graph: g,
      route: r,
      showAllFlow: allFlow,
      cutIds: cuts,
      hoveredFiberId: hovFid,
      hoveredStationId: hovSid,
      hoveredHubCode: hovHub,
      selectedHubCode: selHub,
      fleetCurves: curves,
      lens: activeLens,
      visitorAnalysis: vAnalysis,
      visitorSubTab: vSubTab,
      memberOverlay: mOverlay,
    } = latestRef.current

    const shaderMats: THREE.ShaderMaterial[] = []
    const rayLines: Array<{ line: THREE.Line; fiberId: string }> = []
    const particleItems: Array<{ curvePts: THREE.Vector3[]; speed: number; phase: number; dir: number; color: THREE.Color }> = []
    const pulseRings: Array<{ mesh: THREE.Mesh; baseScale: number; phase: number; speed: number }> = []
    const clsMarkers: THREE.Mesh[] = []
    const focusHubCode = hovHub || selHub
    const lensArcOpacityScale = activeLens === 'visitor' ? 0.14 : activeLens === 'heatmap' ? 0.72 : 1.0

    if (MONITOR_LINKS) {
      // monitor 主题：每条线 = 一台节点到一个延迟探测目标（如上海电信）的实测延迟，从目标所在城市
      // 连到节点，按这条探测的最新延迟上色（src/monitor/latency-palette.ts）。monitor 不测节点之间的
      // 路线，所以不画海缆走向、不做节点互联。
      // 每条线是一根屏幕上宽度恒定的发光细线（src/monitor/glow-line.ts），光脉冲从探测点流向节点，
      // 放大缩小都是连续清晰的一条线。弧线贴地、起落平缓（峰高约为跨度的 9%），近看也落在节点和探测点上。
      flowRef.current = null
      const links = buildProbeLinks(g.stations, pickLatencyRows)
      const focusStations = new Set<string>()
      if (hovSid) focusStations.add(hovSid)
      if (focusHubCode) for (const s of g.hubMap.get(focusHubCode)?.stations ?? []) focusStations.add(s.id)
      const hasFocusLink = links.some((l) => focusStations.has(l.stationId))
      const pixelRatio = Math.min(window.devicePixelRatio || 1, 2)
      links.forEach((link, i) => {
        const focus = focusStations.has(link.stationId)
        // 顶栏的光束开关关掉时，只画鼠标所指节点的线
        if (!allFlow && !focus) return
        const pts = buildProbeArc(link.from, link.to)
        if (!pts) return // the node sits in the probe's own city
        const dim = hasFocusLink && !focus
        // A continuous thread of constant on-screen width with light pulses running
        // probe → node; lower latency runs faster. A timed-out probe is a dashed red line.
        const { mesh, material } = buildGlowLine(pts, {
          color: link.online ? link.hex : 0xf43f5e,
          opacity: (focus ? 1 : dim ? 0.16 : link.online ? 0.9 : 0.7) * lensArcOpacityScale,
          width: focus ? 11 : 8,
          spacing: 26,
          speed: link.online ? 9 + 15 * Math.max(0, 1 - link.ms / 300) : 0,
          phase: (i * 0.618) % 1,
          dashed: !link.online,
          pixelRatio,
        })
        mesh.renderOrder = focus ? 7 : 5
        shaderMats.push(material)
        group.add(mesh)
      })
    } else {
    // 0. QUIET CONTEXT — real-world subsea systems as faint monochrome hairlines.
    //    Context only: it must never compete with the fleet's own links.
    if (activeLens !== 'visitor' && linkStyle === 'trunk') {
      const hairMat = new THREE.LineBasicMaterial({ color: 0xa8bccf, transparent: true, opacity: 0.16, depthWrite: false })
      for (const cable of SAMPLED_AMBIENT) {
        const pts = cable.samples.map(([lon, lat]) => latLonToVec3(lon, lat, GLOBE_RADIUS + 0.12))
        const hair = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), hairMat)
        hair.renderOrder = 1
        group.add(hair)
      }
    }

    // 1. FLEET NETWORK — trunk bundling.
    //    Routes sharing the same physical subsea system merge into ONE trunk (width ∝ √routes carried);
    //    thin feeders branch off to each city. Only the active / focused route is drawn in colour on top.
    type VisibleRoute = {
      corridor: (typeof curves)[number]
      idx: number
      isActive: boolean
      isFault: boolean
      isHov: boolean
      dir: number
    }
    const visibleRoutes: VisibleRoute[] = []
    curves.forEach((corridor, idx) => {
      const { fiber, allFiberIds, allStationIds, fromCode, toCode, realSurface3d, allOffline, hasRealChain } = corridor
      const isActive = [...allFiberIds].some((id) => r.activeFiberIds.has(id))
      const isFault = allOffline || [...allFiberIds].every((id) => r.faultFiberIds.has(id))
      const isHubFocus = !!focusHubCode && (fromCode === focusHubCode || toCode === focusHubCode)
      const isStationHov = !!hovSid && allStationIds.has(hovSid)
      const isHov = (!!hovFid && allFiberIds.has(hovFid)) || isStationHov || isHubFocus
      if (!isActive && !isFault && !isHov && !hasRealChain && !allFlow) return
      const activeHop = isActive ? r.hops.find((h) => allFiberIds.has(h.fiberId)) : null
      const dir = activeHop && activeHop.fromCode !== fromCode ? -1.0 : 1.0
      visibleRoutes.push({ corridor, idx, isActive, isFault, isHov, dir })

      // Invisible raycast spine along the real cable path for hover & shift-click fault drill
      const spineLine = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints(realSurface3d),
        new THREE.LineBasicMaterial({ transparent: true, opacity: 0.0, depthWrite: false }),
      )
      group.add(spineLine)
      rayLines.push({ line: spineLine, fiberId: fiber.id })
    })

    const network = buildRouteNetwork(
      visibleRoutes.map((v) => ({ id: v.corridor.corridorKey, waypoints: v.corridor.realWaypoints })),
    )
    const routeById = new Map(visibleRoutes.map((v) => [v.corridor.corridorKey, v]))
    const edgeSamples = new Map<string, LonLat[]>()
    const hasFocus = visibleRoutes.some((v) => v.isHov)

    if (linkStyle === 'trunk') {
    // 1a. Network edges (quiet steel, crisp dark casing; trunks naturally wider than feeders)
    for (const edge of network.edges) {
      const samples = sampleNetworkEdge(edge)
      edgeSamples.set(edge.key, samples)
      const carried = edge.routeIds.map((id) => routeById.get(id)).filter((v): v is VisibleRoute => Boolean(v))
      if (carried.length === 0) continue
      const allFault = carried.every((v) => v.isFault)
      const touchesFocus = carried.some((v) => v.isHov || v.isActive)
      const halfW = 0.2 + 0.16 * Math.sqrt(carried.length)
      const pts = samples.map(([lon, lat]) => latLonToVec3(lon, lat, GLOBE_RADIUS + 0.18))
      const mat = createCartographicCableMaterial({
        colorHex: allFault ? 0xf43f5e : 0xb4cae0,
        casingHex: 0x030812,
        opacity: (hasFocus && !touchesFocus ? 0.38 : 0.74) * lensArcOpacityScale,
        dashed: allFault,
      })
      shaderMats.push(mat)
      const mesh = new THREE.Mesh(buildSurfaceRibbonGeometry(pts, halfW, 0, true), mat)
      mesh.renderOrder = 3
      group.add(mesh)
    }

    }

    // 1b. Junction nodes where trunks split / merge (real landing clusters), skipping city hubs (DOM markers)
    if (activeLens !== 'visitor') {
      const zVec = new THREE.Vector3(0, 0, 1)
      for (const node of network.nodes.values()) {
        if (node.edgeKeys.size < 3) continue
        const nearHub = g.hubs.some(
          (h) => Math.hypot(((h.coords[0] - node.coord[0] + 540) % 360) - 180, h.coords[1] - node.coord[1]) < 1.2,
        )
        if (nearHub) continue
        const pos = latLonToVec3(node.coord[0], node.coord[1], GLOBE_RADIUS + 0.4)
        const norm = pos.clone().normalize()
        const ring = new THREE.Mesh(
          new THREE.CircleGeometry(0.7, 24),
          new THREE.MeshBasicMaterial({ color: 0x030812, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthWrite: false }),
        )
        ring.position.copy(pos)
        ring.quaternion.setFromUnitVectors(zVec, norm)
        ring.renderOrder = 8
        group.add(ring)
        clsMarkers.push(ring)
        const core = new THREE.Mesh(
          new THREE.CircleGeometry(0.42, 24),
          new THREE.MeshBasicMaterial({ color: 0xe2ecf5, transparent: true, opacity: 0.98, side: THREE.DoubleSide, depthWrite: false }),
        )
        core.position.copy(norm.clone().multiplyScalar(GLOBE_RADIUS + 0.42))
        core.quaternion.setFromUnitVectors(zVec, norm)
        core.renderOrder = 9
        group.add(core)
        clsMarkers.push(core)
      }
    }

    if (linkStyle === 'trunk') {
    // 1c. Active / focused routes: drawn on top, pixel-aligned to the shared trunk.
    //     A tri-network route is literally 3 carrier return paths → render 3 parallel fibres
    //     (电 / 联 / 移, matching the legend) that fan out of each city and converge back into it.
    const camZoom = Math.max(1, camStateRef.current.targetZoom)
    const worldScale = 1 / Math.pow(camZoom, 0.62)
    for (const v of visibleRoutes) {
      if (!v.isActive && !v.isHov && !v.isFault) continue
      const path = composeRoutePath(network, v.corridor.realWaypoints, edgeSamples)
      if (path.length < 2) continue
      const pts = path.map(([lon, lat]) => latLonToVec3(lon, lat, GLOBE_RADIUS + 0.3))
      const prof = v.corridor.profile

      if (v.isFault) {
        const mat = createCartographicCableMaterial({
          colorHex: 0xf43f5e,
          casingHex: 0x030812,
          opacity: 0.95 * lensArcOpacityScale,
          dashed: true,
          zoomExponent: 0,
        })
        shaderMats.push(mat)
        const mesh = new THREE.Mesh(buildSurfaceRibbonGeometry(pts, 0.32 * worldScale, 0, true), mat)
        mesh.renderOrder = 7
        group.add(mesh)
        continue
      }

      const strandHexes =
        v.isActive && prof.carriers.length >= 2
          ? prof.carriers.slice(0, 3).map((c) => parseInt(c.color.replace('#', ''), 16))
          : [prof.kind === 'iepl' ? 0x34d399 : (prof.strandHexes[0] ?? 0x38bdf8)]
      const k = strandHexes.length
      const strandHalf = (k > 1 ? 0.36 : v.isActive ? 0.46 : 0.34) * worldScale
      const gap = 0.8 * worldScale

      if (k > 1) {
        // Dark underlay binds the fibres into one physical ribbon
        const bindMat = createCartographicCableMaterial({
          colorHex: 0x030812,
          casingHex: 0x030812,
          opacity: 0.92 * lensArcOpacityScale,
          zoomExponent: 0,
        })
        shaderMats.push(bindMat)
        const bind = new THREE.Mesh(
          buildSurfaceRibbonGeometry(pts, (gap * (k - 1)) / 2 + strandHalf + 0.14 * worldScale, 0, true),
          bindMat,
        )
        bind.renderOrder = 6
        group.add(bind)
      }

      strandHexes.forEach((hex, si) => {
        const off = (si - (k - 1) / 2) * gap
        const sPts = off === 0 ? pts : offsetSurfacePath(pts, off)
        const mat = createCartographicCableMaterial({
          colorHex: hex,
          casingHex: 0x030812,
          opacity: (v.isActive ? 0.98 : 0.9) * lensArcOpacityScale,
          speed: v.isActive ? 0.22 : 0,
          phase: si * 0.0667,
          direction: v.dir,
          signalStrength: v.isActive ? 0.9 : 0,
          zoomExponent: 0,
        })
        shaderMats.push(mat)
        const mesh = new THREE.Mesh(buildSurfaceRibbonGeometry(sPts, strandHalf, 0, true), mat)
        mesh.renderOrder = 7
        group.add(mesh)
      })
    }

    }

    // 1d. NO-LINE MODE — links exist only as the traffic moving on them.
    flowRef.current = null
    if (linkStyle === 'flow') {
      // Lane width is kept roughly constant on screen across zoom levels
      const flowScale = 1 / Math.pow(Math.max(1, camStateRef.current.targetZoom), 0.7)
      // Close in, lines sink towards the imagery so they stay on their cities (see overlayHeight)
      const zoomNow = camStateRef.current.targetZoom
      const specs: FlowRouteSpec[] = []
      const pixelRatio = Math.min(window.devicePixelRatio || 1, 2)
      for (const v of visibleRoutes) {
        const path = composeRoutePath(network, v.corridor.realWaypoints, edgeSamples)
        if (path.length < 2) continue
        let pts = path.map(([lon, lat]) => latLonToVec3(lon, lat, GLOBE_RADIUS + overlayHeight(0.34, zoomNow)))
        if (v.dir < 0) pts = [...pts].reverse()
        const prof = v.corridor.profile
        const fHub = g.hubMap.get(v.corridor.fromCode)
        const tHub = g.hubMap.get(v.corridor.toCode)
        const mbps =
          (((fHub?.stations.reduce((acc, x) => acc + x.uploadSpeed + x.downloadSpeed, 0) ?? 0) +
            (tHub?.stations.reduce((acc, x) => acc + x.uploadSpeed + x.downloadSpeed, 0) ?? 0)) *
            8) /
          1_000_000
        const dim = hasFocus && !v.isHov && !v.isActive

        // monitor 主题：粒子下面垫一条细的线路线（屏幕上宽度恒定，带深色描边），在亮色陆地和蓝色海面上都看得清
        const routeHex = v.isFault
          ? 0xf43f5e
          : routeLatencyHex(
              [...v.corridor.allStationIds].map((id) => g.stationMap.get(id)),
              v.corridor.fiber.measured ? v.corridor.fiber.latencyMs : undefined,
            )
        const focusTrack = v.isHov || v.isActive
        const trackPts = pts.map((p) => p.clone().setLength(GLOBE_RADIUS + overlayHeight(0.3, zoomNow)))
        const casing = buildGlowLine(trackPts, {
          color: 0x02060d,
          opacity: (dim ? 0.2 : 0.55) * lensArcOpacityScale,
          width: focusTrack ? 12 : 10,
          spacing: 1e6, speed: 0, phase: 0, dashed: false, fade: false, pixelRatio,
        })
        const track = buildGlowLine(trackPts, {
          color: routeHex,
          opacity: (focusTrack ? 1 : dim ? 0.22 : 0.72) * lensArcOpacityScale,
          width: focusTrack ? 9 : 7,
          spacing: v.isFault ? 3 : 1e6, speed: 0, phase: (v.idx * 0.37) % 1, dashed: v.isFault, fade: false, pixelRatio,
          // Close in the particles thin out; these pulses keep the line visibly moving at any zoom
          flow: { spacing: 48, rate: 0.6, gain: focusTrack ? 1 : dim ? 0.35 : 0.9 },
        })
        casing.mesh.renderOrder = 4
        track.mesh.renderOrder = 5
        shaderMats.push(casing.material, track.material)
        group.add(casing.mesh, track.mesh)

        if (v.isFault) {
          // A broken link stalls: sparse, slow red packets that never get anywhere fast
          specs.push({
            pts, count: 10, colors: [0xf43f5e], alpha: 0.9 * lensArcOpacityScale, speed: 1.6,
            reverseFrac: 0, spread: 0.12, size: 3.4, seed: `${v.corridor.corridorKey}:fault`,
          })
          continue
        }
        const carrierHexes = prof.carriers.slice(0, 3).map((cc) => parseInt(cc.color.replace('#', ''), 16))
        const triLanes = v.isActive && carrierHexes.length >= 2
        // monitor 主题：原版的线路与粒子不变，颜色改为这条线所连节点的实测延迟（与图例一致）
        const colors = triLanes ? carrierHexes : [routeHex]
        // Speed encodes route efficiency: effective signal velocity as a share of c (detours crawl, direct routes glide)
        const { percentC } = opticalVelocity(v.corridor.fiber.distanceKm, v.corridor.fiber.latencyMs)
        const efficiency = Math.min(1.25, Math.max(0.45, (percentC || 60) / 60))
        specs.push({
          pts,
          count: Math.round(
            (v.isActive ? 540 : v.isHov ? 180 : 40 + Math.min(110, Math.sqrt(mbps) * 14)) *
              Math.min(2, Math.sqrt(Math.max(1, zoomNow / 2))),
          ),
          colors,
          lanes: triLanes ? carrierHexes.length : 1,
          trainSize: v.isActive ? 5 : 4,
          alpha: (v.isActive ? 0.95 : v.isHov ? 0.95 : dim ? 0.3 : 0.9) * lensArcOpacityScale,
          speed: 12 * efficiency,
          reverseFrac: 0.3,
          spread: (v.isActive ? 2.3 : 1.25) * flowScale,
          size: v.isActive ? 3.0 : v.isHov ? 3.0 : 2.8,
          seed: v.corridor.corridorKey,
        })
      }
      const sys = buildFlowSystem(specs, Math.min(window.devicePixelRatio || 1, 2))
      if (sys) {
        group.add(sys.points)
        flowRef.current = sys
      }
    }
    } // end of the original fleet-network rendering (unused while MONITOR_LINKS)

    // 1b. LIVE REAL-TIME VISITOR IP & ROUTE TRAJECTORY (self route OR admin-only carpool members!)
    if (activeLens === 'visitor' && vSubTab === 'members' && mOverlay) {
      const upVec = new THREE.Vector3(0, 1, 0)
      const zVec = new THREE.Vector3(0, 0, 1)

      mOverlay.pins.forEach((pin, pIdx) => {
        const pinHex = pin.online ? 0xfbbf24 : 0x38bdf8
        const pos = latLonToVec3(pin.coords[0], pin.coords[1], GLOBE_RADIUS + 0.36)
        const norm = pos.clone().normalize()

        const ringMesh = new THREE.Mesh(
          new THREE.RingGeometry(2.4, 3.1, 32),
          new THREE.MeshBasicMaterial({
            color: pinHex,
            transparent: true,
            opacity: 0.78,
            side: THREE.DoubleSide,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          }),
        )
        ringMesh.position.copy(pos)
        ringMesh.quaternion.setFromUnitVectors(zVec, norm)
        group.add(ringMesh)
        pulseRings.push({ mesh: ringMesh, baseScale: pin.online ? 1.15 : 0.95, phase: (pIdx * 0.23) % 1, speed: 0.5 })

        const spireH = pin.online ? 10.6 : 8.2
        const spireMesh = new THREE.Mesh(
          new THREE.CylinderGeometry(0.13, 0.36, spireH, 8),
          new THREE.MeshBasicMaterial({
            color: pinHex,
            transparent: true,
            opacity: 0.86,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          }),
        )
        spireMesh.position.copy(norm.clone().multiplyScalar(GLOBE_RADIUS + 0.3 + spireH * 0.5))
        spireMesh.quaternion.setFromUnitVectors(upVec, norm)
        group.add(spireMesh)

        const tipMesh = new THREE.Mesh(
          new THREE.SphereGeometry(0.55, 10, 10),
          new THREE.MeshBasicMaterial({
            color: 0xffffff,
            transparent: true,
            opacity: 0.94,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          }),
        )
        tipMesh.position.copy(norm.clone().multiplyScalar(GLOBE_RADIUS + 0.3 + spireH))
        group.add(tipMesh)
      })

      mOverlay.arcs.forEach((arc, aIdx) => {
        const distDeg = Math.hypot(arc.fromCoords[0] - arc.toCoords[0], arc.fromCoords[1] - arc.toCoords[1])
        if (distDeg < 0.12) return
        const liftScale = distDeg < 5 ? 1.45 : distDeg < 16 ? 1.18 : 1.06
        const { points3d, surface3d } = buildGreatCircleArc(arc.fromCoords, arc.toCoords, 64, liftScale)
        const curve = new THREE.CatmullRomCurve3(points3d)
        const isClientLeg = arc.kind === 'client-to-landing'
        const cStart = isClientLeg ? 0xfbbf24 : arc.online ? 0x10b981 : 0x38bdf8
        const cMid = isClientLeg ? 0x34d399 : arc.online ? 0x34d399 : 0x60a5fa
        const cEnd = isClientLeg ? 0x38bdf8 : 0x7dd3fc

        const coreMat = createFlowingArcMaterial(cStart, {
          colorMidHex: cMid,
          colorEndHex: cEnd,
          baseOpacity: arc.online ? 0.72 : 0.48,
          pulseStrength: arc.online ? 1.3 : 0.75,
          speed: arc.online ? 0.42 : 0.22,
          phase: (aIdx * 0.19) % 1,
          direction: 1,
        })
        shaderMats.push(coreMat)
        group.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 64, arc.online ? 0.26 : 0.18, 8, false), coreMat))

        group.add(
          new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(surface3d),
            new THREE.LineBasicMaterial({ color: cMid, transparent: true, opacity: 0.2, depthWrite: false }),
          ),
        )

        const orbCount = arc.online ? (distDeg > 35 ? 10 : 7) : 4
        const orbColor = new THREE.Color(cMid)
        for (let k = 0; k < orbCount; k++) {
          particleItems.push({
            curvePts: points3d,
            speed: arc.online ? 0.36 : 0.2,
            phase: (k / orbCount + aIdx * 0.13) % 1,
            dir: 1,
            color: orbColor,
          })
        }
      })
    } else if (activeLens === 'visitor' && vAnalysis) {
      const upVec = new THREE.Vector3(0, 1, 0)
      const zVec = new THREE.Vector3(0, 0, 1)
      const hops = vAnalysis.hops

      // Draw glowing 3D beacon spires & pulsing sonar rings for each key hop (Direct Origin / Matched Exit / CF Edge)
      hops.forEach((hop, hIdx) => {
        const isOrigin = hop.role === 'direct-origin'
        const isExit = hop.role === 'exit'
        const isEdge = hop.role === 'cf-edge'
        const hopHex = isOrigin
          ? 0xfbbf24
          : isEdge
            ? 0x38bdf8
            : hop.isIepl
              ? 0x34d399
              : isExit
                ? vAnalysis.network.colorHex
                : 0x34d399

        const pos = latLonToVec3(hop.coords[0], hop.coords[1], GLOBE_RADIUS + 0.36)
        const norm = pos.clone().normalize()

        // Expanding radar sonar ring
        const rInner = isExit || isOrigin ? 2.8 : 2.1
        const rOuter = isExit || isOrigin ? 3.5 : 2.65
        const ringMesh = new THREE.Mesh(
          new THREE.RingGeometry(rInner, rOuter, 36),
          new THREE.MeshBasicMaterial({
            color: hopHex,
            transparent: true,
            opacity: 0.78,
            side: THREE.DoubleSide,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          }),
        )
        ringMesh.position.copy(pos)
        ringMesh.quaternion.setFromUnitVectors(zVec, norm)
        group.add(ringMesh)
        pulseRings.push({ mesh: ringMesh, baseScale: isExit ? 1.2 : 1.0, phase: (hIdx * 0.25) % 1, speed: 0.52 })

        // Vertical optical spire
        const spireH = isExit ? 12.2 : isOrigin ? 10.6 : isEdge ? 8.8 : 7.2
        const spireMesh = new THREE.Mesh(
          new THREE.CylinderGeometry(0.14, 0.4, spireH, 8),
          new THREE.MeshBasicMaterial({
            color: hopHex,
            transparent: true,
            opacity: 0.88,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          }),
        )
        spireMesh.position.copy(norm.clone().multiplyScalar(GLOBE_RADIUS + 0.3 + spireH * 0.5))
        spireMesh.quaternion.setFromUnitVectors(upVec, norm)
        group.add(spireMesh)

        const tipMesh = new THREE.Mesh(
          new THREE.SphereGeometry(isExit || isOrigin ? 0.65 : 0.48, 12, 12),
          new THREE.MeshBasicMaterial({
            color: 0xffffff,
            transparent: true,
            opacity: 0.96,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          }),
        )
        tipMesh.position.copy(norm.clone().multiplyScalar(GLOBE_RADIUS + 0.3 + spireH))
        group.add(tipMesh)
      })

      // Draw flowing volumetric Fresnel beams connecting each real hop in sequence!
      for (let i = 0; i < hops.length - 1; i++) {
        const fromHop = hops[i]
        const toHop = hops[i + 1]
        const distDeg = Math.hypot(fromHop.coords[0] - toHop.coords[0], fromHop.coords[1] - toHop.coords[1])
        if (distDeg < 0.12) continue

        const liftScale = distDeg < 4 ? 1.45 : distDeg < 12 ? 1.15 : 1.05
        const { points3d, surface3d } = buildGreatCircleArc(fromHop.coords, toHop.coords, 72, liftScale)
        const curve = new THREE.CatmullRomCurve3(points3d)
        const isDirectLeg = fromHop.role === 'direct-origin'
        const isEdgeLeg = toHop.role === 'cf-edge'
        const isIeplLeg = Boolean(fromHop.isIepl || toHop.isIepl)

        const cStart = isDirectLeg ? 0xfbbf24 : isIeplLeg ? 0x10b981 : vAnalysis.network.colorHex
        const cMid = isEdgeLeg ? 0x38bdf8 : isIeplLeg ? 0x34d399 : isDirectLeg ? 0x34d399 : vAnalysis.network.colorHex
        const cEnd = isEdgeLeg ? 0x7dd3fc : isIeplLeg ? 0x6ee7b7 : 0x38bdf8

        const coreMat = createFlowingArcMaterial(cStart, {
          colorMidHex: cMid,
          colorEndHex: cEnd,
          baseOpacity: 0.7,
          pulseStrength: 1.35,
          speed: isEdgeLeg ? 0.48 : 0.34,
          phase: (i * 0.22) % 1,
          direction: 1,
        })
        shaderMats.push(coreMat)
        group.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 72, 0.28, 8, false), coreMat))

        const haloMat = createFlowingArcMaterial(cStart, {
          colorMidHex: cMid,
          colorEndHex: cEnd,
          baseOpacity: 0.2,
          pulseStrength: 0.9,
          speed: isEdgeLeg ? 0.48 : 0.34,
          phase: (i * 0.22) % 1,
          direction: 1,
          softHalo: true,
        })
        shaderMats.push(haloMat)
        group.add(new THREE.Mesh(new THREE.TubeGeometry(curve, 56, 0.72, 8, false), haloMat))

        group.add(
          new THREE.Line(
            new THREE.BufferGeometry().setFromPoints(surface3d),
            new THREE.LineBasicMaterial({ color: cMid, transparent: true, opacity: 0.22, depthWrite: false }),
          ),
        )

        const orbCount = distDeg > 35 ? 14 : 9
        const orbColor = new THREE.Color(cMid)
        for (let k = 0; k < orbCount; k++) {
          particleItems.push({
            curvePts: points3d,
            speed: isEdgeLeg ? 0.42 : 0.3,
            phase: (k / orbCount + i * 0.15) % 1,
            dir: 1,
            color: orbColor,
          })
        }
      }
    }

    // 2. GPU BANDWIDTH PARTICLE STARSTREAM (density & speed dynamically breathe with live Mbps!)
    if (particleItems.length > 0) {
      const pPos = new Float32Array(particleItems.length * 3)
      const pCol = new Float32Array(particleItems.length * 3)
      particleItems.forEach((item, i) => {
        const pt = item.curvePts[Math.floor(item.phase * (item.curvePts.length - 1))]
        pPos[i * 3] = pt.x
        pPos[i * 3 + 1] = pt.y
        pPos[i * 3 + 2] = pt.z
        pCol[i * 3] = item.color.r
        pCol[i * 3 + 1] = item.color.g
        pCol[i * 3 + 2] = item.color.b
      })
      const pGeo = new THREE.BufferGeometry()
      const posAttr = new THREE.BufferAttribute(pPos, 3)
      pGeo.setAttribute('position', posAttr)
      pGeo.setAttribute('color', new THREE.BufferAttribute(pCol, 3))
      const pMat = new THREE.PointsMaterial({
        size: activeLens === 'heatmap' ? 4.8 : 2.8,
        map: getGlowDotTexture(),
        vertexColors: true,
        transparent: true,
        opacity: 0.92,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
      const ptsMesh = new THREE.Points(pGeo, pMat)
      group.add(ptsMesh)
      particleStreamRef.current = {
        points: ptsMesh,
        posAttr,
        items: particleItems.map(({ curvePts, speed, phase, dir }) => ({ curvePts, speed, phase, dir })),
      }
    } else {
      particleStreamRef.current = null
    }

    // 3. 3D HOLOGRAPHIC CITY BANDWIDTH SPIRES (1 slender optical skyline column per server!) + LENS AURAS
    const upAxis = new THREE.Vector3(0, 1, 0)
    const zAxis = new THREE.Vector3(0, 0, 1)
    if (activeLens === 'heatmap') for (const hub of g.hubs) {
      const onlineStations = hub.stations.filter((s) => s.online && !cuts.has(s.id))
      const online = onlineStations.length > 0
      const [lon, lat] = hub.coords
      const hubPos = latLonToVec3(lon, lat, GLOBE_RADIUS + 0.3)
      const hubNormal = hubPos.clone().normalize()
      const totalBps = hub.stations.reduce((acc, s) => acc + s.uploadSpeed + s.downloadSpeed, 0)
      const hubMbps = (totalBps * 8) / 1_000_000

      // A) Heatmap Thermal Territory Aura + Pulsing Ring
      const heatNorm = Math.min(1, hubMbps / 550)
      const auraHex = !online ? 0xf43f5e : heatNorm > 0.62 ? 0xfb7185 : heatNorm > 0.28 ? 0xf59e0b : 0x38bdf8
      const auraRadius = 3.2 + heatNorm * 7.5
      const auraOpacity = 0.38

      const discGeo = new THREE.CircleGeometry(auraRadius, 32)
      const discMat = new THREE.MeshBasicMaterial({
        color: auraHex,
        transparent: true,
        opacity: auraOpacity,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
      const discMesh = new THREE.Mesh(discGeo, discMat)
      discMesh.position.copy(hubPos)
      discMesh.quaternion.setFromUnitVectors(zAxis, hubNormal)
      group.add(discMesh)

      if (online) {
        const rGeo = new THREE.RingGeometry(auraRadius * 0.72, auraRadius * 0.88, 36)
        const rMat = new THREE.MeshBasicMaterial({
          color: auraHex,
          transparent: true,
          opacity: 0.55,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
        const rMesh = new THREE.Mesh(rGeo, rMat)
        rMesh.position.copy(latLonToVec3(lon, lat, GLOBE_RADIUS + 0.38))
        rMesh.quaternion.setFromUnitVectors(zAxis, hubNormal)
        group.add(rMesh)
        pulseRings.push({
          mesh: rMesh,
          baseScale: 1,
          phase: (hub.coords[0] * 0.017 + 10) % 1,
          speed: 0.55 + Math.min(0.45, hubMbps / 900),
        })
      }

      // B) 3D City Bandwidth Spires (heatmap lens only)
      const realList = hub.stations.filter((s) => !s.virtual)
      const spireList = realList.length > 0 ? realList : hub.stations
      const cosLat = Math.max(0.35, Math.cos((lat * Math.PI) / 180))
      const ringSpreadDeg = spireList.length > 6 ? 1.05 : spireList.length > 1 ? 0.65 : 0

      spireList.forEach((st, si) => {
        const stOnline = st.online && !cuts.has(st.id)
        const stMbps = ((st.uploadSpeed + st.downloadSpeed) * 8) / 1_000_000
        const cpuFactor = (st.cpuPct ?? 12) / 100
        const baseH = stOnline
          ? Math.min(13.5, 2.2 + Math.pow(stMbps, 0.58) * 0.42 + cpuFactor * 2.4)
          : 1.4
        const spireH = baseH * 1.42

        let sLon = lon
        let sLat = lat
        if (spireList.length > 1) {
          if (spireList.length > 6 && si === 0) {
            // Center flagship spire inside concentric LAX cluster
          } else {
            const ringLen = spireList.length > 6 ? spireList.length - 1 : spireList.length
            const ringIdx = spireList.length > 6 ? si - 1 : si
            const ang = (Math.PI * 2 * ringIdx) / ringLen
            sLon = lon + (Math.cos(ang) * ringSpreadDeg) / cosLat
            sLat = Math.max(-82, Math.min(82, lat + Math.sin(ang) * ringSpreadDeg))
          }
        }

        const spireColor = !stOnline
          ? 0xf43f5e
          : stMbps > 160
            ? 0xfb7185
            : stMbps > 75
              ? 0xf59e0b
              : 0x38bdf8

        const basePos = latLonToVec3(sLon, sLat, GLOBE_RADIUS + 0.25)
        const norm = basePos.clone().normalize()
        const midPos = norm.clone().multiplyScalar(GLOBE_RADIUS + 0.25 + spireH * 0.5)
        const tipPos = norm.clone().multiplyScalar(GLOBE_RADIUS + 0.25 + spireH)

        const cylGeo = new THREE.CylinderGeometry(0.08, 0.24, spireH, 6, 1, false)
        const cylMat = new THREE.MeshBasicMaterial({
          color: spireColor,
          transparent: true,
          opacity: stOnline ? 0.78 : 0.55,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
        const spireMesh = new THREE.Mesh(cylGeo, cylMat)
        spireMesh.position.copy(midPos)
        spireMesh.quaternion.setFromUnitVectors(upAxis, norm)
        group.add(spireMesh)

        // Luminous jewel tip beacon atop each spire
        const tipGeo = new THREE.SphereGeometry(stOnline ? 0.34 : 0.26, 8, 8)
        const tipMat = new THREE.MeshBasicMaterial({
          color: stOnline ? 0xf8fafc : 0xf43f5e,
          transparent: true,
          opacity: 0.92,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
        const tipMesh = new THREE.Mesh(tipGeo, tipMat)
        tipMesh.position.copy(tipPos)
        group.add(tipMesh)
      })
    }

    pulseRingsRef.current = pulseRings
    clsMarkersRef.current = clsMarkers
    shaderMatsRef.current = shaderMats
    raycastLinesRef.current = rayLines
  }

  // Main WebGL Scene Initialization & 60fps Render Loop
  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    let renderer: THREE.WebGLRenderer
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' })
    } catch {
      onWebGLUnavailableRef.current?.()
      return
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    const initW = container.clientWidth || 1280
    const initH = container.clientHeight || 760
    renderer.setSize(initW, initH, false)
    renderer.domElement.className = 'bb-canvas'
    container.insertBefore(renderer.domElement, container.firstChild)

    const scene = new THREE.Scene()

    // Studio three-point lighting for silky satin-obsidian Earth curvature
    scene.add(new THREE.AmbientLight(0xcbd5e1, 1.05))
    const keyLight = new THREE.DirectionalLight(0xe0f2fe, 1.45)
    keyLight.position.set(240, 170, 260)
    scene.add(keyLight)
    const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.72)
    rimLight.position.set(-220, -80, -160)
    scene.add(rimLight)

    const camera = new THREE.PerspectiveCamera(
      40,
      (container.clientWidth || 1280) / Math.max(1, container.clientHeight || 760),
      0.25,
      2500,
    )

    // 1. Subtle 700-Star Deep-Space Backdrop (refined, understated)
    const starPos = new Float32Array(700 * 3)
    const starCol = new Float32Array(700 * 3)
    for (let i = 0; i < 700; i++) {
      const u = Math.sin(i * 12.9898) * 43758.5453
      const v = Math.sin(i * 78.233 + 2.1) * 24634.6345
      const theta = (u - Math.floor(u)) * Math.PI * 2
      const phi = Math.acos(2 * (v - Math.floor(v)) - 1)
      const r = 720 + (i % 7) * 45
      starPos[i * 3] = r * Math.sin(phi) * Math.cos(theta)
      starPos[i * 3 + 1] = r * Math.cos(phi)
      starPos[i * 3 + 2] = r * Math.sin(phi) * Math.sin(theta)
      const c = i % 6 === 0 ? new THREE.Color(0xbae6fd) : i % 11 === 0 ? new THREE.Color(0xe8c47a) : new THREE.Color(0x94a3b8)
      starCol[i * 3] = c.r
      starCol[i * 3 + 1] = c.g
      starCol[i * 3 + 2] = c.b
    }
    const starGeo = new THREE.BufferGeometry()
    starGeo.setAttribute('position', new THREE.BufferAttribute(starPos, 3))
    starGeo.setAttribute('color', new THREE.BufferAttribute(starCol, 3))
    const stars = new THREE.Points(
      starGeo,
      new THREE.PointsMaterial({
        size: 1.85,
        vertexColors: true,
        transparent: true,
        opacity: 0.48,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    )
    scene.add(stars)

    // 2. Offline-safe 4K Base Earth (recessed 0.14 units inward so curved map tiles NEVER Z-fight!)
    //    + Multi-LOD Real Esri Map Tile Overlay (Satellite / Dark Canvas / Street Map z=2..9)
    const sunDir = computeSunDirection()
    const { dayMap, nightMap, specularMap } = getEarthTextures()
    const earthGeo = new THREE.SphereGeometry(GLOBE_RADIUS - 0.14, 128, 128)
    const earthMat = new THREE.ShaderMaterial({
      uniforms: {
        uDayMap: { value: dayMap },
        uNightMap: { value: nightMap },
        uSpecMap: { value: specularMap },
        uSunDir: { value: sunDir.clone() },
        uDayNight: { value: latestRef.current.dayNight ? 1.0 : 0.0 },
      },
      vertexShader: `
        varying vec2 vUv;
        varying vec3 vWorldNormal;
        varying vec3 vWorldPos;
        void main() {
          vUv = uv;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldPos = wp.xyz;
          vWorldNormal = normalize(mat3(modelMatrix) * normal);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform sampler2D uDayMap;
        uniform sampler2D uNightMap;
        uniform sampler2D uSpecMap;
        uniform vec3 uSunDir;
        uniform float uDayNight;
        varying vec2 vUv;
        varying vec3 vWorldNormal;
        varying vec3 vWorldPos;

        void main() {
          vec3 N = normalize(vWorldNormal);
          vec3 L = normalize(uSunDir);
          vec3 V = normalize(cameraPosition - vWorldPos);

          vec3 dayCol = texture2D(uDayMap, vUv).rgb;
          vec3 nightCol = texture2D(uNightMap, vUv).rgb;
          float specMask = texture2D(uSpecMap, vUv).r;

          float ndl = dot(N, L);
          float dayFactor = smoothstep(-0.14, 0.22, ndl);
          // Razor-delicate rose-amber atmospheric twilight ribbon right along the solar terminator
          float twilight = exp(-ndl * ndl * 46.0);

          // Sunlit ocean satin specular glint
          vec3 H = normalize(L + V);
          float spec = pow(max(dot(N, H), 0.0), 28.0) * specMask * smoothstep(0.0, 0.35, ndl) * 0.36;

          // Balanced dark obsidian mode when uDayNight is toggled off
          vec3 uniformCol = mix(nightCol, dayCol, 0.45);
          vec3 litDay = dayCol * (0.76 + 0.30 * max(ndl, 0.0)) + vec3(0.45, 0.72, 1.0) * spec;
          vec3 solarCol = mix(nightCol * 1.18, litDay, dayFactor) + vec3(0.76, 0.44, 0.38) * twilight * 0.14;

          vec3 col = mix(uniformCol, solarCol, uDayNight);
          // Delicate limb atmospheric blue scatter
          float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.4);
          col += vec3(0.14, 0.46, 0.88) * fresnel * 0.24;

          gl_FragColor = vec4(col, 1.0);
        }
      `,
    })
    earthMatRef.current = earthMat
    scene.add(new THREE.Mesh(earthGeo, earthMat))

    const tileMgr = new GlobeTileManager({
      style: mapStyle,
      dayNight: latestRef.current.dayNight,
      sunDir,
      baseRadius: GLOBE_RADIUS,
      maxAnisotropy: renderer.capabilities.getMaxAnisotropy(),
    })
    tileMgrRef.current = tileMgr
    scene.add(tileMgr.group)

    // 3a. Delicate Inner Atmospheric Rim (FrontSide Fresnel twilight glaze)
    const innerRimGeo = new THREE.SphereGeometry(GLOBE_RADIUS * 1.005, 72, 72)
    const innerRimMat = new THREE.ShaderMaterial({
      vertexShader: `
        varying vec3 vNormal;
        varying vec3 vViewDir;
        void main() {
          vNormal = normalize(normalMatrix * normal);
          vec4 wp = modelViewMatrix * vec4(position, 1.0);
          vViewDir = normalize(-wp.xyz);
          gl_Position = projectionMatrix * wp;
        }
      `,
      fragmentShader: `
        varying vec3 vNormal;
        varying vec3 vViewDir;
        void main() {
          float f = pow(clamp(1.0 - max(0.0, dot(vNormal, vViewDir)), 0.0, 1.0), 3.8);
          vec3 col = mix(vec3(0.10, 0.40, 0.86), vec3(0.42, 0.80, 1.0), f);
          gl_FragColor = vec4(col, f * 0.46);
        }
      `,
      blending: THREE.AdditiveBlending,
      side: THREE.FrontSide,
      transparent: true,
      depthWrite: false,
    })
    scene.add(new THREE.Mesh(innerRimGeo, innerRimMat))

    // 3b. Soft Outer Atmospheric Corona (fades smoothly before camera enters close-up street zoom)
    const atmoGeo = new THREE.SphereGeometry(GLOBE_RADIUS * 1.13, 72, 72)
    const atmoMat = new THREE.ShaderMaterial({
      uniforms: {
        uFade: { value: 1.0 },
      },
      vertexShader: `
        varying vec3 vNormal;
        varying vec3 vViewDir;
        void main() {
          vNormal = normalize(normalMatrix * normal);
          vec4 wp = modelViewMatrix * vec4(position, 1.0);
          vViewDir = normalize(-wp.xyz);
          gl_Position = projectionMatrix * wp;
        }
      `,
      fragmentShader: `
        uniform float uFade;
        varying vec3 vNormal;
        varying vec3 vViewDir;
        void main() {
          float d = clamp(dot(-vNormal, vViewDir), 0.0, 1.0);
          float glow = pow(d, 3.8) * 0.42 * uFade;
          vec3 col = mix(vec3(0.06, 0.26, 0.72), vec3(0.30, 0.74, 1.0), clamp(d * 1.7, 0.0, 1.0));
          gl_FragColor = vec4(col, glow);
        }
      `,
      blending: THREE.AdditiveBlending,
      side: THREE.BackSide,
      transparent: true,
      depthWrite: false,
    })
    scene.add(new THREE.Mesh(atmoGeo, atmoMat))

    // 4. Dynamic TeleGeography Subsea Cables & Telemetry Group
    const dynamicGroup = new THREE.Group()
    dynamicGroupRef.current = dynamicGroup
    scene.add(dynamicGroup)
    rebuildDynamicGeometry()

    const dom = renderer.domElement
    const raycaster = new THREE.Raycaster()
    raycaster.params.Line.threshold = 2.6
    const ndc = new THREE.Vector2()

    const applyTargetZoom = (rawZoom: number) => {
      const nextZ = clampBackboneZoom(rawZoom, BACKBONE_3D_ZOOM_MAX)
      camStateRef.current.targetZoom = nextZ
      const rounded = Math.round(nextZ * 100) / 100
      if (Math.abs(rounded - lastReportedZoomRef.current) >= 0.01) {
        lastReportedZoomRef.current = rounded
        onZoomChangeRef.current(rounded)
      }
    }

    const handleWheel = (e: WheelEvent) => {
      const targetEl = e.target as HTMLElement | null
      if (targetEl?.closest('.bb-globe-lens-bar, .bb-visitor-panel, .aob-hover-card')) return
      e.preventDefault()
      onUserInteractRef.current?.()
      applyTargetZoom(camStateRef.current.targetZoom * wheelZoomFactor(e))
    }

    type SafariGestureEvent = Event & { scale?: number }
    let gestureBaseZoom: number | null = null
    const handleGestureStart = (e: Event) => {
      e.preventDefault()
      onUserInteractRef.current?.()
      gestureBaseZoom = camStateRef.current.targetZoom
    }
    const handleGestureChange = (e: Event) => {
      e.preventDefault()
      if (activePointers.size >= 2) return
      const ge = e as SafariGestureEvent
      if (gestureBaseZoom !== null && typeof ge.scale === 'number' && Number.isFinite(ge.scale) && ge.scale > 0) {
        applyTargetZoom(gestureBaseZoom * ge.scale)
      }
    }
    const handleGestureEnd = (e: Event) => {
      e.preventDefault()
      gestureBaseZoom = null
    }

    const activePointers = new Map<number, { x: number; y: number }>()
    let pinchState: { dist: number; zoom: number } | null = null

    const handlePointerDown = (e: PointerEvent) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return
      const targetEl = e.target as HTMLElement | null
      if (targetEl?.closest('.bb-globe-lens-bar, .bb-visitor-panel, .aob-hover-card')) return
      onUserInteractRef.current?.()
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (activePointers.size === 2) {
        const [p1, p2] = [...activePointers.values()]
        pinchState = { dist: Math.max(10, Math.hypot(p2.x - p1.x, p2.y - p1.y)), zoom: camStateRef.current.targetZoom }
        dragRef.current = null
        camStateRef.current.velLon = 0
        camStateRef.current.velLat = 0
        return
      }
      if (activePointers.size > 2) return
      camStateRef.current.targetLon = null
      camStateRef.current.targetLat = null
      camStateRef.current.velLon = 0
      camStateRef.current.velLat = 0
      dragRef.current = {
        pointerId: e.pointerId,
        lastX: e.clientX,
        lastY: e.clientY,
        startX: e.clientX,
        startY: e.clientY,
        lastMoveTs: performance.now(),
        moved: false,
      }
    }
    const handlePointerMove = (e: PointerEvent) => {
      if (activePointers.has(e.pointerId)) {
        activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      }
      if (activePointers.size === 2 && pinchState) {
        const [p1, p2] = [...activePointers.values()]
        const dist = Math.max(10, Math.hypot(p2.x - p1.x, p2.y - p1.y))
        applyTargetZoom(pinchState.zoom * (dist / pinchState.dist))
        return
      }
      const drag = dragRef.current
      if (!drag || drag.pointerId !== e.pointerId) return
      const dx = e.clientX - drag.lastX
      const dy = e.clientY - drag.lastY
      drag.lastX = e.clientX
      drag.lastY = e.clientY
      drag.lastMoveTs = performance.now()
      if (!drag.moved && Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) > 4.5) {
        drag.moved = true
      }
      if (!drag.moved) return
      const cam = camStateRef.current
      const sens = 0.22 / Math.max(0.75, cam.zoom)
      const dLon = -dx * sens
      const dLat = dy * sens
      cam.lon = ((cam.lon + dLon + 540) % 360) - 180
      cam.lat = Math.max(-68, Math.min(68, cam.lat + dLat))
      // Smooth EMA velocity scaled down at deep zoom so releasing never flings past a city
      const maxVelLon = 2.4 / Math.max(1, cam.zoom * 0.75)
      const maxVelLat = 1.6 / Math.max(1, cam.zoom * 0.75)
      cam.velLon = Math.max(-maxVelLon, Math.min(maxVelLon, cam.velLon * 0.55 + dLon * 0.45))
      cam.velLat = Math.max(-maxVelLat, Math.min(maxVelLat, cam.velLat * 0.55 + dLat * 0.45))
    }
    const handlePointerUp = (e: PointerEvent) => {
      activePointers.delete(e.pointerId)
      if (activePointers.size < 2 && pinchState) {
        pinchState = null
        suppressClickUntilRef.current = performance.now() + 200
      }
      const drag = dragRef.current
      if (!drag || drag.pointerId !== e.pointerId) return
      const wasMoved = drag.moved
      const idleMs = performance.now() - drag.lastMoveTs
      dragRef.current = null
      // If user stopped moving >60ms before releasing, stop dead with zero drift/fling!
      if (idleMs > 60) {
        camStateRef.current.velLon = 0
        camStateRef.current.velLat = 0
      }
      if (wasMoved) {
        suppressClickUntilRef.current = performance.now() + 180
        return
      }
      const targetEl = e.target as HTMLElement | null
      if (targetEl?.closest('.aob-pin, .aob-label')) return
      // Shift/Alt + Click on a fiber cuts it for sandbox drill; plain click simply clears selection cleanly
      if (e.shiftKey || e.altKey) {
        const rect = dom.getBoundingClientRect()
        ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1)
        raycaster.setFromCamera(ndc, camera)
        const lineHits = raycaster.intersectObjects(raycastLinesRef.current.map((item) => item.line), false)
        if (lineHits.length > 0) {
          const match = raycastLinesRef.current.find((item) => item.line === lineHits[0].object)
          if (match) {
            onToggleCutRef.current(match.fiberId)
            return
          }
        }
      }
      onSelectStationRef.current(null)
      onSelectHubRef.current(null)
    }

    container.addEventListener('wheel', handleWheel, { passive: false })
    container.addEventListener('gesturestart', handleGestureStart, { passive: false } as AddEventListenerOptions)
    container.addEventListener('gesturechange', handleGestureChange, { passive: false } as AddEventListenerOptions)
    container.addEventListener('gestureend', handleGestureEnd, { passive: false } as AddEventListenerOptions)
    container.addEventListener('pointerdown', handlePointerDown)
    window.addEventListener('pointermove', handlePointerMove)
    window.addEventListener('pointerup', handlePointerUp)
    window.addEventListener('pointercancel', handlePointerUp)

    let raf = 0
    let lastMarkerSync = 0
    // Flow clock for the route particles: slows as you zoom in (see flowTimeScale)
    let flowClock = 0
    let lastFlowSec = -1
    const tmpVec = new THREE.Vector3()
    const camDir = new THREE.Vector3()

    const animate = (now: number) => {
      const c = camStateRef.current
      const {
        graph: g,
        route: r,
        autoOrbit: orbit,
        cutIds: cuts,
        selectedHubCode: selHub,
        fleetCurves: curves,
        hoveredFiberId: hovFid,
      } = latestRef.current

      c.zoom += (c.targetZoom - c.zoom) * 0.14
      c.tilt += (c.targetTilt - c.tilt) * 0.1

      if (!dragRef.current) {
        if (c.targetLon !== null && c.targetLat !== null) {
          const dLon = ((c.targetLon - c.lon + 540) % 360) - 180
          const dLat = c.targetLat - c.lat
          if (Math.hypot(dLon, dLat) < 0.08) {
            c.lon = c.targetLon
            c.lat = c.targetLat
            c.targetLon = null
            c.targetLat = null
          } else {
            c.lon = ((c.lon + dLon * 0.11 + 540) % 360) - 180
            c.lat += dLat * 0.11
          }
        } else if (Math.hypot(c.velLon, c.velLat) > 0.012) {
          c.lon = ((c.lon + c.velLon + 540) % 360) - 180
          c.lat = Math.max(-68, Math.min(68, c.lat + c.velLat))
          c.velLon *= 0.91
          c.velLat *= 0.91
        } else if (orbit) {
          c.lon = ((c.lon + 0.07 / Math.max(1, c.zoom) + 540) % 360) - 180
        }
      }

      const dist = globeDistanceForZoom(c.zoom)
      camera.position.copy(latLonToVec3(c.lon, c.lat, dist))
      // Close in the camera is only a few units above the ground: pull the near plane in with it
      const nearPlane = Math.min(0.25, Math.max(0.001, (dist - GLOBE_RADIUS) * 0.25))
      if (Math.abs(camera.near - nearPlane) > nearPlane * 0.05) {
        camera.near = nearPlane
        camera.updateProjectionMatrix()
      }

      const effectiveTilt = c.tilt * Math.max(0, 1 - Math.max(0, c.zoom - 1.35) / 0.72)
      if (effectiveTilt > 0.01) {
        const lookPt = latLonToVec3(c.lon, Math.min(82, c.lat + 24 * effectiveTilt), GLOBE_RADIUS * 0.72)
        camera.lookAt(lookPt)
      } else {
        camera.lookAt(0, 0, 0)
      }

      // Stream & fade multi-LOD real map tiles matching the current camera view & zoom level
      tileMgr.update(camera, c.zoom, now, container.clientWidth || 1280, container.clientHeight || 760)
      atmoMat.uniforms.uFade.value = THREE.MathUtils.clamp((dist - 116) / 24, 0, 1)

      // Advance GLSL flowing light-beam shader time + zoom-consistent GIS cable widths + CLS dots at 60fps
      const sec = now * 0.001
      for (const mat of shaderMatsRef.current) {
        mat.uniforms.uTime.value = sec
        if (mat.uniforms.uZoom) mat.uniforms.uZoom.value = c.zoom
        // Screen-space lines need the drawing buffer size to keep their pixel width
        if (mat.uniforms.uResolution) renderer.getDrawingBufferSize(mat.uniforms.uResolution.value)
      }
      if (clsMarkersRef.current.length > 0) {
        const clsScale = 1 / Math.pow(Math.max(1, c.zoom), 0.65)
        for (const m of clsMarkersRef.current) m.scale.setScalar(clsScale)
      }

      if (earthMatRef.current) {
        earthMatRef.current.uniforms.uDayNight.value = latestRef.current.dayNight ? 1.0 : 0.0
      }

      // Advance live-bandwidth particle starstream smoothly along each great-circle arch
      flowClock += (lastFlowSec < 0 ? 0 : Math.min(0.1, Math.max(0, sec - lastFlowSec))) * flowTimeScale(c.zoom)
      lastFlowSec = sec
      if (flowRef.current) updateFlowSystem(flowRef.current, flowClock, c.zoom)

      const pStream = particleStreamRef.current
      if (pStream) {
        const arr = pStream.posAttr.array as Float32Array
        for (let i = 0; i < pStream.items.length; i++) {
          const item = pStream.items[i]
          let t = (item.phase + sec * item.speed * item.dir) % 1
          if (t < 0) t += 1
          const maxIdx = item.curvePts.length - 1
          const fIdx = t * maxIdx
          const i0 = Math.floor(fIdx)
          const i1 = Math.min(maxIdx, i0 + 1)
          const frac = fIdx - i0
          const a = item.curvePts[i0]
          const b = item.curvePts[i1]
          arr[i * 3] = a.x + (b.x - a.x) * frac
          arr[i * 3 + 1] = a.y + (b.y - a.y) * frac
          arr[i * 3 + 2] = a.z + (b.z - a.z) * frac
        }
        pStream.posAttr.needsUpdate = true
      }

      // Gently breathe expanding sonar/radar pulse rings
      for (const pr of pulseRingsRef.current) {
        const p = (pr.phase + sec * pr.speed) % 1
        const s = pr.baseScale * (0.75 + p * 1.45)
        pr.mesh.scale.set(s, s, 1)
        const m = pr.mesh.material as THREE.MeshBasicMaterial
        m.opacity = (1 - p) * 0.52
      }

      stars.rotation.y = now * 0.000012
      renderer.render(scene, camera)

      // Synchronously update existing DOM marker transforms on EVERY frame for 0-lag 60fps pixel-lock!
      const cw = container.clientWidth || 1280
      const ch = container.clientHeight || 760
      if (Math.abs(camera.aspect - cw / Math.max(1, ch)) > 0.002) {
        camera.aspect = cw / Math.max(1, ch)
        camera.updateProjectionMatrix()
        renderer.setSize(cw, ch, false)
        renderer.render(scene, camera)
        lastMarkerSync = 0
      }

      camDir.copy(camera.position).normalize()
      const cityObstacles: ScreenBoxObstacle[] = []
      for (const hub of g.hubs) {
        const el = markerElsRef.current.get(hub.code)
        if (!el) continue
        const worldPt = latLonToVec3(hub.coords[0], hub.coords[1], GLOBE_RADIUS + overlayHeight(0.35, c.zoom))
        const facing = worldPt.clone().normalize().dot(camDir) > 0.12
        tmpVec.copy(worldPt).project(camera)
        const sx = (tmpVec.x * 0.5 + 0.5) * cw
        const sy = (-tmpVec.y * 0.5 + 0.5) * ch
        const vis = facing && tmpVec.z < 1 && sx > 20 && sx < cw - 20 && sy > 20 && sy < ch - 20
        el.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0)`
        el.style.opacity = vis ? '1' : '0'
        el.style.pointerEvents = vis ? '' : 'none'
        if (vis) {
          cityObstacles.push({ x: sx, y: sy, width: 78, height: 28 })
          cityObstacles.push({ x: sx, y: sy - 24, width: 88, height: 22 })
        }
      }

      const activeSortedNow = curves
        .filter((fc) => [...fc.allFiberIds].some((id) => r.activeFiberIds.has(id)))
        .sort((a, b) => b.fiber.distanceKm - a.fiber.distanceKm)
      const focusCurveNow =
        (hovFid ? curves.find((fc) => fc.allFiberIds.has(hovFid)) : null) ||
        activeSortedNow[0] ||
        null
      const pickOpenOceanAnchor = (pts: THREE.Vector3[]): THREE.Vector3 => {
        if (pts.length < 4) return pts[Math.floor(pts.length / 2)] ?? new THREE.Vector3()
        const iStart = Math.floor(pts.length * 0.28)
        const iEnd = Math.max(iStart, Math.floor(pts.length * 0.74))
        let bestPt = pts[Math.floor((iStart + iEnd) / 2)]
        let bestScore = -1e9
        const projTmp = new THREE.Vector3()
        for (let i = iStart; i <= iEnd; i++) {
          const dot = pts[i].clone().normalize().dot(camDir)
          if (dot <= 0.1) continue
          projTmp.copy(pts[i]).project(camera)
          const px = (projTmp.x * 0.5 + 0.5) * cw
          const py = (-projTmp.y * 0.5 + 0.5) * ch
          if (px < 150 || px > cw - 150 || py < 70 || py > ch - 84) continue
          // Strongly penalize proximity to any visible city marker/label so the cable badge ALWAYS floats in open ocean
          let penalty = 0
          for (const obs of cityObstacles) {
            const dx = Math.abs(px - obs.x)
            const dy = Math.abs(py - 22 - obs.y)
            if (dx < 165 && dy < 44) penalty += 2.5
            else if (dx < 210 && dy < 64) penalty += 0.6
          }
          const score = dot - penalty
          if (score > bestScore) {
            bestScore = score
            bestPt = pts[i]
          }
        }
        return bestPt
      }

      if (apexElRef.current && focusCurveNow) {
        const anchorPt = pickOpenOceanAnchor(focusCurveNow.realSurface3d)
        const facing = anchorPt.clone().normalize().dot(camDir) > 0.1
        tmpVec.copy(anchorPt).project(camera)
        const ax = (tmpVec.x * 0.5 + 0.5) * cw
        const ay = (-tmpVec.y * 0.5 + 0.5) * ch
        const vis = facing && tmpVec.z < 1 && ax > 140 && ax < cw - 140 && ay > 64 && ay < ch - 80
        apexElRef.current.style.transform = `translate3d(${ax.toFixed(1)}px, ${(ay - 22).toFixed(1)}px, 0) translate(-50%, -50%)`
        apexElRef.current.style.opacity = vis ? '1' : '0'
      }

      for (const tgt of probeTargetsRef.current) {
        const el = probeTargetElsRef.current.get(tgt.id)
        if (!el) continue
        const pt = latLonToVec3(tgt.at[0], tgt.at[1], GLOBE_RADIUS + 0.4)
        const facing = pt.clone().normalize().dot(camDir) > 0.08
        tmpVec.copy(pt).project(camera)
        const ox = (tmpVec.x * 0.5 + 0.5) * cw
        const oy = (-tmpVec.y * 0.5 + 0.5) * ch
        const vis = facing && tmpVec.z < 1 && ox > 12 && ox < cw - 12 && oy > 12 && oy < ch - 12
        el.style.transform = `translate3d(${ox.toFixed(1)}px, ${oy.toFixed(1)}px, 0)`
        el.style.opacity = vis ? '1' : '0'
      }

      const leaderParts: string[] = []
      const overlayInputs: OverlayLabelInput[] = []
      const overlayEls = new Map<string, { el: HTMLDivElement; color: string }>()
      const panelMarginRight = latestRef.current.lens === 'visitor' && !latestRef.current.visitorPanelCollapsed ? 356 : 24
      const layoutBounds = {
        minX: 24,
        maxX: Math.max(220, cw - panelMarginRight),
        minY: 54,
        maxY: Math.max(180, ch - 46),
      }

      if (latestRef.current.lens === 'visitor' && latestRef.current.visitorSubTab === 'members' && latestRef.current.memberOverlay) {
        for (const pin of latestRef.current.memberOverlay.pins) {
          const el = visitorPinElsRef.current.get(pin.id)
          if (!el) continue
          const spireTop = pin.online ? 11.2 : 8.8
          const pt = latLonToVec3(pin.coords[0], pin.coords[1], GLOBE_RADIUS + spireTop)
          const facing = pt.clone().normalize().dot(camDir) > 0.06
          tmpVec.copy(pt).project(camera)
          const ox = (tmpVec.x * 0.5 + 0.5) * cw
          const oy = (-tmpVec.y * 0.5 + 0.5) * ch
          const vis = facing && tmpVec.z < 1 && ox > 24 && ox < cw - 24 && oy > 24 && oy < ch - 24
          if (!vis) {
            el.style.opacity = '0'
            continue
          }
          overlayEls.set(pin.id, { el, color: pin.online ? 'rgba(251,191,36,0.72)' : 'rgba(148,163,184,0.58)' })
          overlayInputs.push({
            id: pin.id,
            anchorX: ox,
            anchorY: oy,
            width: Math.max(88, el.offsetWidth || 126),
            height: Math.max(22, el.offsetHeight || 24),
            priority: (pin.online ? 10 : 0) + pin.memberNames.length,
          })
        }
      } else if (latestRef.current.lens === 'visitor' && latestRef.current.visitorAnalysis) {
        const hops = latestRef.current.visitorAnalysis.hops
        for (const hop of hops) {
          const el = visitorPinElsRef.current.get(hop.id)
          if (!el) continue
          const spireTop = hop.role === 'exit' ? 12.6 : hop.role === 'direct-origin' ? 11.0 : hop.role === 'cf-edge' ? 9.2 : 7.6
          const pt = latLonToVec3(hop.coords[0], hop.coords[1], GLOBE_RADIUS + spireTop)
          const facing = pt.clone().normalize().dot(camDir) > 0.06
          tmpVec.copy(pt).project(camera)
          const ox = (tmpVec.x * 0.5 + 0.5) * cw
          const oy = (-tmpVec.y * 0.5 + 0.5) * ch
          const vis = facing && tmpVec.z < 1 && ox > 24 && ox < cw - 24 && oy > 24 && oy < ch - 24
          if (!vis) {
            el.style.opacity = '0'
            continue
          }
          const color =
            hop.role === 'direct-origin'
              ? 'rgba(251,191,36,0.72)'
              : hop.role === 'cf-edge'
                ? 'rgba(56,189,248,0.72)'
                : 'rgba(52,211,153,0.78)'
          const preferOffset: [number, number] =
            hop.role === 'direct-origin'
              ? [-96, -34]
              : hop.role === 'cf-edge'
                ? [72, 34]
                : [0, -34]
          overlayEls.set(hop.id, { el, color })
          overlayInputs.push({
            id: hop.id,
            anchorX: ox,
            anchorY: oy,
            width: Math.max(100, el.offsetWidth || 168),
            height: Math.max(22, el.offsetHeight || 24),
            priority: hop.role === 'exit' ? 20 : hop.role === 'direct-origin' ? 15 : 10,
            preferOffset,
          })
        }
      }

      if (overlayInputs.length > 0) {
        const placed = layoutGlobeOverlayLabels(overlayInputs, cityObstacles, layoutBounds)
        for (const p of placed) {
          const entry = overlayEls.get(p.id)
          if (!entry) continue
          entry.el.style.transform = `translate3d(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px, 0) translate(-50%, -50%)`
          entry.el.style.opacity = '1'
          if (p.shifted) {
            leaderParts.push(
              `<line x1="${p.anchorX.toFixed(1)}" y1="${p.anchorY.toFixed(1)}" x2="${p.x.toFixed(1)}" y2="${p.y.toFixed(1)}" stroke="${entry.color}" stroke-width="1.15" stroke-dasharray="3 2.5" />` +
                `<circle cx="${p.anchorX.toFixed(1)}" cy="${p.anchorY.toFixed(1)}" r="2.6" fill="${entry.color}" />`,
            )
          }
        }
      }

      if (leaderSvgRef.current) {
        const svgHtml = leaderParts.join('')
        if (leaderSvgRef.current.dataset.prev !== svgHtml) {
          leaderSvgRef.current.dataset.prev = svgHtml
          leaderSvgRef.current.innerHTML = svgHtml
        }
      }

      if (lastMarkerSync === 0 || now - lastMarkerSync > 32) {
        lastMarkerSync = now
        const endpointCodes = new Set<string>()
        if (r.from) endpointCodes.add(r.from.code)
        if (r.to) endpointCodes.add(r.to.code)

        const rawMarkers: ProjectedMarker[] = g.hubs.map((hub) => {
          const worldPt = latLonToVec3(hub.coords[0], hub.coords[1], GLOBE_RADIUS + overlayHeight(0.35, c.zoom))
          const facing = worldPt.clone().normalize().dot(camDir) > 0.12
          tmpVec.copy(worldPt).project(camera)
          const sx = (tmpVec.x * 0.5 + 0.5) * cw
          const sy = (-tmpVec.y * 0.5 + 0.5) * ch
          const cutCount = hub.stations.filter((s) => !s.online || cuts.has(s.id)).length
          const onlineCount = Math.max(0, hub.stations.length - cutCount)
          const allDown = onlineCount === 0
          const partialDown = cutCount > 0 && !allDown
          const totalBps = hub.stations.reduce((acc, s) => acc + s.uploadSpeed + s.downloadSpeed, 0)
          return {
            hub,
            x: sx,
            y: sy,
            labelOffsetX: 0,
            labelOffsetY: -22,
            visible: facing && tmpVec.z < 1 && sx > 20 && sx < cw - 20 && sy > 20 && sy < ch - 20,
            allDown,
            partialDown,
            onlineCount,
            isEndpoint: endpointCodes.has(hub.code),
            isSelected: selHub === hub.code,
            hasTri: hub.stations.some((s) => resolveStationCarrier(s).kind === 'tri-premium'),
            hasIepl: hub.stations.some((s) => resolveStationCarrier(s).kind === 'iepl'),
            totalBps,
            dots: computeClusterDots(hub.stations, cuts),
          }
        })

        // De-overlap floating text pills against BOTH other labels AND neighboring city dot-rings!
        const placedLabels: Array<{ x: number; y: number }> = []
        const pinCenters = rawMarkers.filter((m) => m.visible).map((m) => ({ code: m.hub.code, x: m.x, y: m.y }))
        const labelCandidates = [
          [0, -26],
          [0, 26],
          [62, 0],
          [-62, 0],
          [58, -24],
          [-58, -24],
          [58, 24],
          [-58, 24],
          [0, -48],
          [0, 48],
        ]
        const order = [...rawMarkers].sort(
          (a, b) => Number(b.isEndpoint) - Number(a.isEndpoint) || b.hub.realCount - a.hub.realCount,
        )
        for (const m of order) {
          if (!m.visible) continue
          let chosenX = 0
          let chosenY = -26
          for (const [ox, oy] of labelCandidates) {
            const lx = m.x + ox
            const ly = m.y + oy
            const hitsLabel = placedLabels.some((p) => Math.abs(p.x - lx) < 96 && Math.abs(p.y - ly) < 24)
            const hitsOtherPin = pinCenters.some((p) => p.code !== m.hub.code && Math.abs(p.x - lx) < 48 && Math.abs(p.y - ly) < 20)
            if (!hitsLabel && !hitsOtherPin) {
              chosenX = ox
              chosenY = oy
              break
            }
          }
          m.labelOffsetX = chosenX
          m.labelOffsetY = chosenY
          placedLabels.push({ x: m.x + chosenX, y: m.y + chosenY })
        }
        setMarkers(rawMarkers)

        // Active / Hovered trans-Pacific Tri-Carrier Apex Pill
        const activeSorted = curves
          .filter((fc) => [...fc.allFiberIds].some((id) => r.activeFiberIds.has(id)))
          .sort((a, b) => b.fiber.distanceKm - a.fiber.distanceKm)
        // monitor 主题：不显示推测的海缆名 / 线路类型标签
        const focusCurve = !SHOW_ROUTE_APEX
          ? null
          : (hovFid ? curves.find((fc) => fc.allFiberIds.has(hovFid)) : null) ||
            activeSorted[0] ||
            null
        if (focusCurve) {
          const anchorPt = pickOpenOceanAnchor(focusCurve.realSurface3d)
          const facing = anchorPt.clone().normalize().dot(camDir) > 0.1
          tmpVec.copy(anchorPt).project(camera)
          const ax = (tmpVec.x * 0.5 + 0.5) * cw
          const ay = (-tmpVec.y * 0.5 + 0.5) * ch
          if (facing && tmpVec.z < 1 && ax > 140 && ax < cw - 140 && ay > 64 && ay < ch - 80) {
            setApexTag({
              x: ax,
              y: ay - 22,
              visible: true,
              profile: focusCurve.profile,
              latencyMs: focusCurve.fiber.latencyMs,
              isFault: focusCurve.allOffline || [...focusCurve.allFiberIds].every((id) => r.faultFiberIds.has(id)),
              cableLabel: focusCurve.realCableLabel,
            })
          } else {
            setApexTag(null)
          }
        } else {
          setApexTag(null)
        }
      }

      raf = requestAnimationFrame(animate)
    }

    raf = requestAnimationFrame(animate)

    const handleResize = () => {
      const w = container.clientWidth || 1280
      const h = container.clientHeight || 760
      camera.aspect = w / Math.max(1, h)
      camera.updateProjectionMatrix()
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
      renderer.setSize(w, h, false)
      lastMarkerSync = 0
    }
    const ro = new ResizeObserver(handleResize)
    ro.observe(container)
    window.addEventListener('resize', handleResize)

    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      window.removeEventListener('resize', handleResize)
      container.removeEventListener('wheel', handleWheel)
      container.removeEventListener('gesturestart', handleGestureStart)
      container.removeEventListener('gesturechange', handleGestureChange)
      container.removeEventListener('gestureend', handleGestureEnd)
      container.removeEventListener('pointerdown', handlePointerDown)
      window.removeEventListener('pointermove', handlePointerMove)
      window.removeEventListener('pointerup', handlePointerUp)
      window.removeEventListener('pointercancel', handlePointerUp)
      tileMgr.dispose()
      tileMgrRef.current = null
      renderer.dispose()
      if (dom.parentNode === container) container.removeChild(dom)
    }
  }, [])

  const zoomBucket = Math.round(Math.log2(Math.max(0.75, zoom)) * 3)
  useEffect(() => {
    rebuildDynamicGeometry()
  }, [
    graph, route, showAllFlow, cutIds, hoveredFiberId, hoveredStationId, hoveredHubCode,
    selectedHubCode, fleetCurves, lens, visitorAnalysis, visitorSubTab, memberOverlay, zoomBucket,
  ])

  const hoveredMarker = hoveredHubCode ? markers.find((m) => m.hub.code === hoveredHubCode && m.visible) ?? null : null
  const pinnedVisitorHops = useMemo(() => {
    if (lens !== 'visitor' || !visitorAnalysis) return []
    return visitorAnalysis.hops.filter((h) => h.role === 'direct-origin' || h.role === 'exit' || h.role === 'cf-edge')
  }, [lens, visitorAnalysis])

  return (
    <div ref={containerRef} className="bb-canvas-wrap bb-webgl-wrap">
      {/* Floating Holographic Globe Lens Bar (Routing / Real-Time Visitor Trace / Throughput Heatmap + Real Solar Terminator) */}
      <div className="bb-globe-lens-bar bb-mono" role="toolbar" aria-label="3D 地球全息镜片切换">
        <div className="bb-lens-seg">
          <button
            type="button"
            className={lens === 'routing' ? 'is-active' : ''}
            onClick={() => setLens('routing')}
            title="三网优化光桥 + 实时网速粒子星河 + 3D 流量光柱"
          >
            延迟光束
          </button>
          <button
            type="button"
            className={lens === 'visitor' ? 'is-active is-visitor' : ''}
            onClick={() => setLens('visitor')}
            title="实时检测当前访客真实访问 IP、ASN 运营商、接入 Cloudflare 边缘 PoP 与所走转发线路"
          >
            访客线路
          </button>
          <button
            type="button"
            className={lens === 'heatmap' ? 'is-active is-heat' : ''}
            onClick={() => setLens('heatmap')}
            title="按节点实时吞吐量渲染热力光晕与3D负载摩天楼"
          >
            流量热力
          </button>
        </div>
        <div className="bb-lens-seg bb-mapstyle-seg" role="group" aria-label="地球底图风格">
          <button
            type="button"
            className={mapStyle === 'satellite' ? 'is-active is-sat' : ''}
            onClick={() => setMapStyle('satellite')}
            title="真彩高清卫星地图（Esri World Imagery + 地名国界，最高 24× 城市港口级）"
          >
            卫星
          </button>
          <button
            type="button"
            className={mapStyle === 'dark' ? 'is-active' : ''}
            onClick={() => setMapStyle('dark')}
            title="暗夜极简底图（Esri Dark Gray Canvas + 城市标注）"
          >
            暗夜
          </button>
          <button
            type="button"
            className={mapStyle === 'voyager' ? 'is-active is-day' : ''}
            onClick={() => setMapStyle('voyager')}
            title="高清街道地图（Esri World Street Map，含地形、路网与完整地名）"
          >
            地图
          </button>
        </div>
        <button
          type="button"
          className={`bb-lens-solar ${dayNight ? 'is-on' : ''}`}
          onClick={() => setDayNight((v) => !v)}
          title="切换真实天文太阳昼夜晨昏线"
        >
          {dayNight ? '☀ 昼夜' : '☾ 均光'}
        </button>
      </div>

      {/* Real-Time Live Visitor IP & Route Inspector Panel (active in 'visitor' lens) */}
      {lens === 'visitor' && (
        <aside className={`bb-visitor-panel ${visitorPanelCollapsed ? 'is-collapsed' : ''}`} aria-label="实时访客 IP 与线路检测">
          <div className="bb-vp-head">
            <div className="bb-vp-title-wrap">
              <span className={`bb-vp-live-dot ${visitorLoading ? 'is-loading' : visitorError ? 'is-err' : ''}`} />
              <span className="bb-vp-title">实时访客线路检测</span>
            </div>
            <div className="bb-vp-actions bb-mono">
              <button
                type="button"
                className="bb-vp-mini-btn"
                onClick={() => setMaskOwnIp((v) => !v)}
                title={maskOwnIp ? '显示完整 IP' : '隐藏 IP 中间段（便于截图）'}
              >
                {maskOwnIp ? '显示IP' : '打码'}
              </button>
              <button
                type="button"
                className="bb-vp-mini-btn"
                disabled={visitorSubTab === 'members' ? adminMembersLoading : visitorLoading}
                onClick={() => {
                  if (visitorSubTab === 'members') {
                    void fetchAdminMembers(includeSelfMembers)
                  } else {
                    void runVisitorDetection(true, true)
                    if (adminMembers) void fetchAdminMembers(includeSelfMembers)
                  }
                }}
                title={visitorSubTab === 'members' ? '刷新套餐成员实时访问数据' : '立即重新探测当前真实 IP 与所走线路'}
              >
                {(visitorSubTab === 'members' ? adminMembersLoading : visitorLoading) ? '刷新中…' : '↻ 刷新'}
              </button>
              <button
                type="button"
                className="bb-vp-mini-btn"
                onClick={() => setVisitorPanelCollapsed((v) => !v)}
              >
                {visitorPanelCollapsed ? '展开' : '收起'}
              </button>
            </div>
          </div>

          {!visitorPanelCollapsed && (
            <>
              {adminMembers && (
                <div className="bb-vp-subtabs" role="tablist" aria-label="访客视图切换">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={visitorSubTab === 'self'}
                    className={visitorSubTab === 'self' ? 'is-active' : ''}
                    onClick={() => setVisitorSubTab('self')}
                  >
                    本机线路
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={visitorSubTab === 'members'}
                    className={visitorSubTab === 'members' ? 'is-active is-members' : ''}
                    onClick={() => setVisitorSubTab('members')}
                  >
                    套餐成员
                    <em className="bb-mono">
                      {adminMembers.summary.online_now}/{adminMembers.summary.total_members}
                    </em>
                  </button>
                </div>
              )}

              {visitorSubTab === 'members' && adminMembers ? (
                <div className="bb-members-view">
                  <div className="bb-vp-card bb-member-summary">
                    <div className="bb-vp-row-top">
                      <span className="bb-vp-kicker">
                        {adminMembers.summary.package_names[0] || '套餐成员访问'} ·{' '}
                        {adminMembers.access_level === 'admin' ? '管理员视角' : '脱敏公开'}
                      </span>
                      {adminMembers.access_level === 'admin' && (
                        <button
                          type="button"
                          className={`bb-vp-switch bb-mono ${includeSelfMembers ? 'is-on' : ''}`}
                          onClick={() => {
                            setSelectedMemberUser(null)
                            setIncludeSelfMembers((v) => !v)
                          }}
                          title="切换是否包含自己的管理员账号与本机 IP"
                        >
                          {includeSelfMembers ? '含本机' : '已排除本机'}
                        </button>
                      )}
                    </div>
                    <div className="bb-member-kpis bb-mono">
                      <div>
                        <span>当前在线</span>
                        <strong className="is-ok">{adminMembers.summary.online_now} 人</strong>
                      </div>
                      <div>
                        <span>今日活跃</span>
                        <strong>{adminMembers.summary.active_today}/{adminMembers.summary.total_members}</strong>
                      </div>
                      <div>
                        <span>今日合计</span>
                        <strong>{formatBytesCompact(adminMembers.summary.today_bytes)}</strong>
                      </div>
                    </div>
                    <div className="bb-vp-sub">
                      点击下方成员卡片可在 3D 地球高亮其「来源城市 → 中转 → 落地」链路{selectedMemberUser ? '（再次点击恢复全部）' : ''}。
                    </div>
                  </div>

                  <div className="bb-member-list">
                    {adminMembers.members.length === 0 ? (
                      <div className="bb-vp-sub">暂无其他套餐成员记录</div>
                    ) : (
                      adminMembers.members.map((m) => {
                        const isSelected = selectedMemberUser === m.username
                        const isAdminView = adminMembers.access_level === 'admin'
                        const limitPct =
                          m.traffic_limit_bytes > 0
                            ? Math.min(100, Math.round((m.cycle_bytes / m.traffic_limit_bytes) * 100))
                            : 0
                        const dispName = isAdminView
                          ? maskMemberUsername(m.nickname || m.username, maskOwnIp)
                          : m.nickname || m.username
                        const compactedIps = compactMemberClientIps(m.client_ips)
                        const visibleRoutes = m.active_routes.slice(0, isSelected ? 6 : 1)
                        const visibleIps = compactedIps.slice(0, isSelected ? 5 : 1)
                        const hiddenDetailsCount =
                          Math.max(0, m.active_routes.length - visibleRoutes.length) +
                          Math.max(0, compactedIps.length - visibleIps.length)
                        return (
                          <div
                            key={m.username}
                            className={`bb-vp-card bb-member-card ${m.online_now ? 'is-online' : ''} ${isSelected ? 'is-selected' : ''}`}
                            onClick={() => {
                              const nextSel = isSelected ? null : m.username
                              setSelectedMemberUser(nextSel)
                              if (nextSel) {
                                const ov = buildMemberGlobeOverlay(adminMembers.members, nextSel, graph)
                                if (ov.focusCoords) {
                                  camStateRef.current.targetLon = ov.focusCoords[0] + 10
                                  camStateRef.current.targetLat = Math.max(-52, Math.min(52, ov.focusCoords[1]))
                                  camStateRef.current.velLon = 0
                                  camStateRef.current.velLat = 0
                                }
                              }
                            }}
                          >
                            <div className="bb-member-head">
                              <div className="bb-member-id">
                                <span className={`bb-member-dot ${m.online_now ? 'is-online' : m.active_today ? 'is-today' : ''}`} />
                                <strong>{dispName}</strong>
                                {m.is_self && <span className="bb-member-self-tag bb-mono">本机</span>}
                                {m.online_now && <span className="bb-member-live-tag bb-mono">在线</span>}
                              </div>
                              <span className="bb-member-time bb-mono">{formatRelativeTime(m.last_seen)}</span>
                            </div>

                            <div className="bb-member-metrics bb-mono">
                              <span>今日 <b>{formatBytesCompact(m.today_bytes)}</b></span>
                              <span>
                                周期 {formatBytesCompact(m.cycle_bytes)}
                                {m.traffic_limit_bytes > 0 ? ` / ${formatBytesCompact(m.traffic_limit_bytes)}` : ''}
                              </span>
                              {m.peak_down_bps > 0 && <span>峰值 {formatSpeedCompact(m.peak_down_bps)}</span>}
                            </div>

                            {m.traffic_limit_bytes > 0 && (
                              <div className="bb-member-bar" aria-hidden="true">
                                <i style={{ width: `${Math.max(2, limitPct)}%` }} />
                              </div>
                            )}

                            {visibleRoutes.length > 0 && (
                              <div className="bb-member-routes">
                                {visibleRoutes.map((rt, rIdx) => (
                                  <button
                                    key={`${rt.relay_name}-${rt.landing_name}-${rIdx}`}
                                    type="button"
                                    className="bb-member-route-chip bb-mono"
                                    onClick={(e) => {
                                      e.stopPropagation()
                                      const st = graph.stations.find(
                                        (s) => !s.virtual && (s.name === rt.landing_name || s.name.includes(rt.landing_name)),
                                      )
                                      if (st) {
                                        onSelectHub(null)
                                        onSelectStation(st.id)
                                      }
                                    }}
                                  >
                                    <span>{rt.relay_name} → {rt.landing_name}</span>
                                    <em>{rt.hits}次</em>
                                  </button>
                                ))}
                              </div>
                            )}

                            {visibleIps.length > 0 && (
                              <div className="bb-member-ips">
                                {visibleIps.map((cip, cIdx) => {
                                  const cityZh = localizeMemberCity(cip.city, cip.region, cip.country)
                                  return (
                                    <button
                                      key={`${cip.ip}-${cityZh}-${cIdx}`}
                                      type="button"
                                      className="bb-member-ip-row bb-mono"
                                      onClick={(e) => {
                                        e.stopPropagation()
                                        if (typeof cip.lon === 'number' && typeof cip.lat === 'number') {
                                          camStateRef.current.targetLon = cip.lon + 10
                                          camStateRef.current.targetLat = Math.max(-52, Math.min(52, cip.lat))
                                          camStateRef.current.velLon = 0
                                          camStateRef.current.velLat = 0
                                        }
                                      }}
                                    >
                                      <span className="bb-member-ip-addr">
                                        {isAdminView ? formatMaskedIpDisplay(cip.ip, maskOwnIp) : cip.ip}
                                        <em> · {cityZh}</em>
                                      </span>
                                      <span className="bb-member-ip-loc">
                                        {cip.isp ? `${cip.isp} → ` : '→ '}
                                        {cip.server_name}
                                        {cip.serverCount > 1 ? ` 等${cip.serverCount}节点` : ''} ({cip.hits}次)
                                      </span>
                                    </button>
                                  )
                                })}
                              </div>
                            )}

                            {!isSelected && hiddenDetailsCount > 0 && (
                              <div className="bb-member-more bb-mono">点击卡片展开其余 {hiddenDetailsCount} 条线路 / IP 并在地球聚焦</div>
                            )}
                          </div>
                        )
                      })
                    )}
                  </div>
                </div>
              ) : visitorError && !visitorTelemetry ? (
                <div className="bb-vp-error">
                  实时探测失败：{visitorError}
                </div>
              ) : !visitorTelemetry || !visitorAnalysis ? (
                <div className="bb-vp-loading bb-mono">
                  正在从边缘节点实时探测你的 IP 与接入线路…
                </div>
              ) : (
                <>
                  {/* 1. Primary Real Access IP (Same-Origin CF Worker / Live Edge) */}
                  <div className="bb-vp-card">
                    <div className="bb-vp-row-top">
                      <span className="bb-vp-kicker">
                        {visitorAnalysis.isSplitTunnel ? '当前代理 / 访问出口 IP' : '当前实时访问 IP'}
                      </span>
                      <span className="bb-vp-proto bb-mono">
                        {visitorTelemetry.ip.includes(':') ? 'IPv6' : 'IPv4'}
                        {visitorTelemetry.http_protocol ? ` · ${visitorTelemetry.http_protocol}` : ''}
                      </span>
                    </div>
                    <div className="bb-vp-ip bb-mono">
                      {formatMaskedIpDisplay(visitorTelemetry.ip, maskOwnIp)}
                    </div>
                    <div className="bb-vp-meta">
                      <span>
                        {Array.from(new Set([visitorTelemetry.country, visitorTelemetry.region, visitorTelemetry.city].filter(Boolean))).join(' · ') || '未知地区'}
                      </span>
                      <span className="bb-mono" style={{ color: visitorAnalysis.network.colorCss }}>
                        {visitorAnalysis.network.backboneLabel}
                      </span>
                    </div>
                    <div className="bb-vp-edge-strip bb-mono">
                      <span>
                        接入边缘 <b>{visitorAnalysis.coloInfo ? `${visitorAnalysis.coloInfo.code} ${visitorAnalysis.coloInfo.name}` : visitorTelemetry.colo || '—'}</b>
                      </span>
                      <span>
                        {visitorTelemetry.tcp_rtt_ms != null
                          ? `${visitorTelemetry.source === 'local-preview' ? 'CF' : 'TCP'} ${Math.round(visitorTelemetry.tcp_rtt_ms)}ms`
                          : visitorTelemetry.http_rtt_ms != null
                            ? `RTT ${Math.round(visitorTelemetry.http_rtt_ms)}ms`
                            : ''}
                      </span>
                    </div>
                  </div>

                  {/* 2. Split-Tunnel Direct Domestic Comparison (opt-in only for strict privacy) */}
                  <div className={`bb-vp-card is-split ${visitorAnalysis.isSplitTunnel ? 'is-proxy' : ''}`}>
                    <div className="bb-vp-row-top">
                      <span className="bb-vp-kicker">分流入口对比（可选第三方）</span>
                      <button
                        type="button"
                        className={`bb-vp-switch bb-mono ${dualProbeEnabled ? 'is-on' : ''}`}
                        onClick={() => setDualProbeEnabled((v) => !v)}
                        title="默认关闭以保护隐私；开启后会请求 myip.ipip.net 对比国内直连 IP 与代理出口是否一致"
                      >
                        双测: {dualProbeEnabled ? '开' : '关'}
                      </button>
                    </div>
                    {!dualProbeEnabled ? (
                      <div className="bb-vp-sub">默认仅走本站同源边缘（零第三方外发 · 仅本人可见）。点击右上「双测」可对比直连与代理分流。</div>
                    ) : directProbe.status === 'ok' && directProbe.ip ? (
                      <>
                        <div className="bb-vp-split-line bb-mono">
                          <span className={`bb-vp-pill ${visitorAnalysis.isSplitTunnel ? 'is-warn' : 'is-ok'}`}>
                            {visitorAnalysis.isSplitTunnel ? '⚡ 检测到分流代理' : '直连 / 全局单出口'}
                          </span>
                          <span>{formatMaskedIpDisplay(directProbe.ip, maskOwnIp)}</span>
                        </div>
                        {directProbe.label && <div className="bb-vp-sub">{directProbe.label}{directProbe.rttMs ? ` · ${directProbe.rttMs}ms` : ''}</div>}
                      </>
                    ) : (
                      <div className="bb-vp-sub">直连探针暂不可达（仅展示当前同源接入结果）</div>
                    )}
                  </div>

                  {/* 3. Real Route / Line Verdict & Hop-by-Hop Pipeline */}
                  <div className={`bb-vp-card is-verdict is-${visitorAnalysis.kind}`}>
                    <div className="bb-vp-row-top">
                      <span className="bb-vp-kicker">所走线路判定</span>
                      {visitorAnalysis.matchReason && (
                        <span className="bb-vp-match-tag bb-mono">{visitorAnalysis.matchReason}</span>
                      )}
                    </div>
                    <div className="bb-vp-headline">{visitorAnalysis.headline}</div>
                    <div className="bb-vp-sub">{visitorAnalysis.subline}</div>

                    {/* Real Hop-by-Hop Pipeline */}
                    {visitorAnalysis.hops.length > 0 && (
                      <div className="bb-vp-hops">
                        {visitorAnalysis.hops.map((hop, idx) => (
                          <button
                            key={hop.id}
                            type="button"
                            className={`bb-vp-hop is-${hop.role} ${hop.stationId ? 'is-clickable' : ''}`}
                            onClick={() => {
                              if (hop.stationId) {
                                onSelectHub(null)
                                onSelectStation(hop.stationId)
                              } else {
                                camStateRef.current.targetLon = hop.coords[0] + 12
                                camStateRef.current.targetLat = Math.max(-55, Math.min(55, hop.coords[1]))
                              }
                            }}
                          >
                            <span className="bb-vp-hop-idx bb-mono">{idx + 1}</span>
                            <span className="bb-vp-hop-body">
                              <strong>{hop.label}</strong>
                              {hop.sub && (
                                <em className="bb-mono">
                                  {maskOwnIp
                                    ? hop.sub
                                        .replace(visitorTelemetry.ip, formatMaskedIpDisplay(visitorTelemetry.ip, true))
                                        .replace(directProbe.ip || '', formatMaskedIpDisplay(directProbe.ip || '', true))
                                    : hop.sub}
                                </em>
                              )}
                            </span>
                            {hop.ms != null && <span className="bb-vp-hop-ms bb-mono">{hop.ms}ms</span>}
                          </button>
                        ))}
                      </div>
                    )}

                    {/* When visitor is Mainland China Direct, surface carrier-matched fleet routes */}
                    {visitorAnalysis.carrierHints.length > 0 && (
                      <div className="bb-vp-hints">
                        <div className="bb-vp-kicker">匹配你当前 {visitorAnalysis.network.carrierName} 的机群优选</div>
                        {visitorAnalysis.carrierHints.map((h) => (
                          <button
                            key={h.stationId}
                            type="button"
                            className="bb-vp-hint-row"
                            onClick={() => {
                              onSelectHub(null)
                              onSelectStation(h.stationId)
                            }}
                          >
                            <span>{h.flag} {h.destLabel} · {h.stationName}</span>
                            <em className={`bb-mono ${h.isIepl ? 'is-iepl' : ''}`}>
                              {h.routeTag}{h.estMs != null ? ` ${h.estMs}ms` : ''}
                            </em>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              )}
            </>
          )}
        </aside>
      )}

      {/* AoBoBo-Style Precision Surface-Projected Constellation Markers & Luxury Tooltips */}
      <div className="bb-3d-badges" aria-label="全球节点星簇与三网优化光缆">
        <svg ref={leaderSvgRef} className="bb-pin-leaders" aria-hidden="true" />
        {/* Live Visitor Route 3D Floating Pins (Self route OR Admin carpool member source cities) */}
        {lens === 'visitor' && visitorSubTab === 'members' && memberOverlay
          ? memberOverlay.pins.map((pin) => (
              <div
                key={pin.id}
                ref={(el) => {
                  if (el) visitorPinElsRef.current.set(pin.id, el)
                  else visitorPinElsRef.current.delete(pin.id)
                }}
                className={`bb-visitor-pin is-direct-origin ${pin.online ? '' : 'is-idle'} bb-mono`}
              >
                <i />
                <strong>{formatMemberPinDisplay(pin, adminMembers?.access_level === 'admin' && maskOwnIp)}</strong>
              </div>
            ))
          : lens === 'visitor' &&
            pinnedVisitorHops.map((hop) => (
              <div
                key={hop.id}
                ref={(el) => {
                  if (el) visitorPinElsRef.current.set(hop.id, el)
                  else visitorPinElsRef.current.delete(hop.id)
                }}
                className={`bb-visitor-pin is-${hop.role} bb-mono`}
              >
                <i />
                <strong>{hop.label}</strong>
                {hop.ms != null && <span>{hop.ms}ms</span>}
              </div>
            ))}

        {/* Mid-Air Tri-Carrier Spectrum Pill — shows ALL 3 carrier routes (电 / 联 / 移) cleanly! */}
        {lens === 'routing' && apexTag && apexTag.visible && (
          <div
            ref={apexElRef}
            className={`bb-3d-apex-pill ${apexTag.cableLabel ? 'is-real' : ''} ${apexTag.isFault ? 'is-down' : apexTag.profile.kind === 'tri-premium' ? 'is-tri' : ''}`}
            style={{ transform: `translate3d(${apexTag.x.toFixed(1)}px, ${apexTag.y.toFixed(1)}px, 0) translate(-50%, -50%)` }}
          >
            {apexTag.cableLabel && (
              <>
                <strong className="bb-apex-cable">{apexTag.cableLabel}</strong>
                <span className="bb-apex-sep">·</span>
              </>
            )}
            {apexTag.isFault ? (
              <strong>× FAULT</strong>
            ) : apexTag.profile.carriers.length >= 2 ? (
              <span className="bb-apex-carriers">
                {apexTag.profile.carriers.map((c) => (
                  <span key={c.code} className="bb-apex-carrier-item">
                    <i style={{ background: c.color }} />
                    <em>{c.shortPrefix}</em>
                    <b>{c.routeType}</b>
                  </span>
                ))}
              </span>
            ) : (
              <>
                <span className="bb-apex-dots" aria-hidden="true">
                  {apexTag.profile.strandHexes.map((hex, i) => (
                    <i key={i} style={{ background: `#${hex.toString(16).padStart(6, '0')}` }} />
                  ))}
                </span>
                <strong>{apexTag.profile.shortTag}</strong>
              </>
            )}
            <span className="bb-apex-sep">·</span>
            <span className="bb-mono">{apexTag.latencyMs.toFixed(1)} ms</span>
          </div>
        )}

        {/* 延迟探测点：线条的起点，标注探测项自己的名字 */}
        {lens === 'routing' &&
          probeTargetList.map((t) => (
            <div
              key={t.id}
              ref={(el) => {
                if (el) probeTargetElsRef.current.set(t.id, el)
                else probeTargetElsRef.current.delete(t.id)
              }}
              className="mt-probe-pin"
              style={{ opacity: 0 }}
              aria-hidden="true"
            >
              <i />
              <span>{t.label}</span>
            </div>
          ))}

        {/* Precision AoBoBo-Inspired Dot-Constellation Markers Locked Directly onto 3D Cities */}
        {markers.map((m) => {
          if (!m.visible) return null
          const isMulti = m.hub.stations.length > 1
          const ringSize = m.dots.length > 6 ? 32 : isMulti ? 24 : 16
          return (
            <div
              key={m.hub.code}
              ref={(el) => {
                if (el) markerElsRef.current.set(m.hub.code, el)
                else markerElsRef.current.delete(m.hub.code)
              }}
              className="aob-marker-anchor"
              style={{ transform: `translate3d(${m.x.toFixed(1)}px, ${m.y.toFixed(1)}px, 0)` }}
            >
              {/* Glowing Concentric Beacon + Exact Individual Server Micro-Dots */}
              <button
                type="button"
                className={`aob-pin ${m.allDown ? 'is-down' : m.hasIepl ? 'is-iepl' : m.hasTri ? 'is-tri' : ''} ${m.isSelected || m.isEndpoint ? 'is-active' : ''}`}
                style={{ width: ringSize, height: ringSize }}
                aria-label={`${m.hub.cityZh}，${m.hub.realCount} 台服务器`}
                onMouseEnter={() => {
                  setHoveredHubCode(m.hub.code)
                  const firstFib = graph.fibers.find((f) => f.fromId === m.hub.stations[0]?.id || f.toId === m.hub.stations[0]?.id)
                  if (firstFib) onHoverFiberRef.current(firstFib.id)
                }}
                onMouseLeave={() => {
                  setHoveredHubCode((cur) => (cur === m.hub.code ? null : cur))
                  onHoverFiberRef.current(null)
                }}
                onClick={(e) => {
                  e.stopPropagation()
                  if (performance.now() < suppressClickUntilRef.current) return
                  if (isMulti) {
                    onSelectStation(null)
                    onSelectHub(m.isSelected ? null : m.hub.code)
                  } else {
                    onSelectHub(null)
                    onSelectStation(m.hub.stations[0].id)
                  }
                }}
                onDoubleClick={(e) => {
                  e.stopPropagation()
                  onDoubleClickHub(m.hub)
                }}
              >
                {!m.allDown && <span className="aob-ripple" aria-hidden="true" />}
                <span className="aob-ring-shell" aria-hidden="true">
                  {m.dots.map((dot) => (
                    <i
                      key={dot.id}
                      className={`aob-dot is-${dot.status} ${m.dots.length === 1 ? 'is-single' : ''}`}
                      style={{
                        transform: `translate(${dot.x}px, ${dot.y}px)`,
                        ...(dot.color && dot.status !== 'down' ? { background: dot.color, boxShadow: `0 0 0 2px rgba(5,8,14,0.85), 0 0 10px ${dot.color}` } : {}),
                      }}
                    />
                  ))}
                </span>
              </button>

              {/* Restrained, De-Overlapped Minimal City Pill */}
              <button
                type="button"
                className={`aob-label ${m.allDown ? 'is-down' : m.partialDown ? 'is-warn' : m.isSelected || m.isEndpoint ? 'is-active' : ''}`}
                style={{ transform: `translate(${m.labelOffsetX}px, ${m.labelOffsetY}px) translate(-50%, -50%)` }}
                onMouseEnter={() => setHoveredHubCode(m.hub.code)}
                onMouseLeave={() => setHoveredHubCode((cur) => (cur === m.hub.code ? null : cur))}
                onClick={(e) => {
                  e.stopPropagation()
                  if (performance.now() < suppressClickUntilRef.current) return
                  if (isMulti) {
                    onSelectStation(null)
                    onSelectHub(m.isSelected ? null : m.hub.code)
                  } else {
                    onSelectHub(null)
                    onSelectStation(m.hub.stations[0].id)
                  }
                }}
              >
                <span className="aob-label-city">{m.hub.cityZh}</span>
                {lens === 'routing' && isMulti && <em className="bb-mono">{m.hub.realCount}</em>}
                {lens === 'visitor' && (() => {
                  if (visitorSubTab === 'members' && memberOverlay?.activeHubCodes.has(m.hub.code)) {
                    return <em className="bb-mono aob-lens-tag is-ok">成员活跃</em>
                  }
                  const isHit = visitorAnalysis?.matchedStation?.code === m.hub.code
                  if (isHit) return <em className="bb-mono aob-lens-tag is-ok">当前出口</em>
                  return isMulti ? <em className="bb-mono">{m.hub.realCount}</em> : null
                })()}
                {lens === 'heatmap' && (
                  <em className="bb-mono aob-lens-tag is-heat">
                    {formatSpeedCompact(m.totalBps)}
                  </em>
                )}
              </button>
            </div>
          )
        })}

        {/* AoBoBo-Style Floating Frosted-Glass Hover Card with Real Local Time & Fleet Summary */}
        {hoveredMarker && !selectedHubCode && (
          <div
            className="aob-hover-card"
            style={{
              left: Math.min(window.innerWidth - 260, Math.max(16, hoveredMarker.x + 26)),
              top: Math.max(76, hoveredMarker.y - 42),
            }}
          >
            <div className="aob-hc-top">
              <strong>{hoveredMarker.hub.cityZh}</strong>
              <span className="bb-mono aob-hc-code">{hoveredMarker.hub.code}</span>
              {formatHubLocalTime(hoveredMarker.hub.code) && (
                <span className="bb-mono aob-hc-time">当地 {formatHubLocalTime(hoveredMarker.hub.code)}</span>
              )}
            </div>
            <div className="aob-hc-meta">
              <span>
                在线 <b className="bb-mono">{hoveredMarker.onlineCount}/{hoveredMarker.hub.stations.length}</b> 台
              </span>
            </div>
            <div className="aob-hc-flow bb-mono">
              实时吞吐 {formatSpeedCompact(hoveredMarker.hub.stations.reduce((s, x) => s + x.uploadSpeed + x.downloadSpeed, 0))}
              <em>点击展开全部机群 →</em>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
