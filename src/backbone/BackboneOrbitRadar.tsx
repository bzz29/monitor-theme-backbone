import { useEffect, useMemo, useRef, useState } from 'react'
import * as THREE from 'three'
import { ExternalLink, Radio, ShieldCheck, X } from 'lucide-react'
import {
  computeFleetDefaultCenter,
  formatSpeedCompact,
  greatCircleKm,
  type BackboneGraph,
  type BackboneStation,
} from './backbone-model'
import { countryFlag, resolveStationCarrier } from './carrier-tier'
import { displayStationName, UnlockMicroBadges } from './telemetry-widgets'
import { openServerDetail } from '../server-detail-route'
import {
  BACKBONE_ZOOM_MAX,
  clampBackboneZoom,
  radarRadiusForZoom,
  radarZoomForRadius,
  wheelZoomFactor,
} from './zoom-math'

interface BackboneOrbitRadarProps {
  graph: BackboneGraph
  cutIds: ReadonlySet<string>
  hoveredStationId: string | null
  privacyMode: boolean
  autoOrbit: boolean
  zoom: number
  resetSignal: number
  onZoomChange: (next: number) => void
  onSelectStation: (stationId: string | null) => void
  onHoverStation: (stationId: string | null) => void
}

interface OrbitNodePlacement {
  station: BackboneStation
  ring: 1 | 2 | 3
  radius: number
  angle: number
  y: number
  pos: THREE.Vector3
  colorHex: number
  online: boolean
  mbps: number
  upstreamIds: string[]
  downstreamIds: string[]
}

interface OrbitBridge {
  id: string
  fromId: string // 'CORE' or stationId
  toId: string
  fromPos: THREE.Vector3
  toPos: THREE.Vector3
  points3d: THREE.Vector3[]
  kind: 'tri' | 'iepl' | 'relay' | 'landing-bridge' | 'offline'
  latencyMs?: number
  chainName?: string
  mbps: number
}

const RING_RADII: Record<1 | 2 | 3, number> = { 1: 40, 2: 74, 3: 108 }

let cachedOrbTex: THREE.CanvasTexture | null = null
function getOrbTexture(): THREE.CanvasTexture {
  if (cachedOrbTex) return cachedOrbTex
  const c = document.createElement('canvas')
  c.width = 64
  c.height = 64
  const ctx = c.getContext('2d')!
  const g = ctx.createRadialGradient(32, 32, 0, 32, 32, 32)
  g.addColorStop(0, 'rgba(255, 255, 255, 1)')
  g.addColorStop(0.28, 'rgba(255, 255, 255, 0.84)')
  g.addColorStop(0.62, 'rgba(255, 255, 255, 0.22)')
  g.addColorStop(1, 'rgba(255, 255, 255, 0)')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, 64, 64)
  cachedOrbTex = new THREE.CanvasTexture(c)
  return cachedOrbTex
}

function buildOrbitArc(a: THREE.Vector3, b: THREE.Vector3, lift: number, segments = 40): THREE.Vector3[] {
  const mid = a.clone().add(b).multiplyScalar(0.5)
  mid.y += lift
  const curve = new THREE.QuadraticBezierCurve3(a, mid, b)
  return curve.getPoints(segments)
}

function createRadarBeamMaterial(
  cStart: number,
  cMid: number,
  cEnd: number,
  opts: { baseOpacity: number; pulseStrength: number; speed: number; phase: number; dashed?: boolean },
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uColorStart: { value: new THREE.Color(cStart) },
      uColorMid: { value: new THREE.Color(cMid) },
      uColorEnd: { value: new THREE.Color(cEnd) },
      uBaseOpacity: { value: opts.baseOpacity },
      uPulseStrength: { value: opts.pulseStrength },
      uSpeed: { value: opts.speed },
      uPhase: { value: opts.phase },
      uDashed: { value: opts.dashed ? 1.0 : 0.0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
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
      uniform float uDashed;
      varying vec2 vUv;

      void main() {
        float t = vUv.x;
        float endFade = smoothstep(0.0, 0.08, t) * smoothstep(1.0, 0.92, t);
        vec3 baseCol = t < 0.5
          ? mix(uColorStart, uColorMid, t * 2.0)
          : mix(uColorMid, uColorEnd, (t - 0.5) * 2.0);

        if (uDashed > 0.5) {
          float dash = smoothstep(0.4, 0.55, fract(t * 20.0 - uTime * 0.3));
          gl_FragColor = vec4(baseCol, uBaseOpacity * endFade * dash);
          return;
        }

        float head = fract(uPhase + uTime * uSpeed);
        float d = fract(head - t);
        float tail = exp(-d * 10.0) * smoothstep(0.0, 0.02, d);
        float pulse = clamp(tail * uPulseStrength, 0.0, 1.3);
        vec3 col = mix(baseCol, vec3(0.96, 0.99, 1.0), clamp(pulse * 0.6, 0.0, 0.85));
        gl_FragColor = vec4(col, clamp((uBaseOpacity + pulse * 0.85) * endFade, 0.0, 1.0));
      }
    `,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  })
}

export function BackboneOrbitRadar({
  graph,
  cutIds,
  hoveredStationId,
  privacyMode,
  autoOrbit,
  zoom,
  resetSignal,
  onZoomChange,
  onSelectStation,
  onHoverStation,
}: BackboneOrbitRadarProps) {
  const containerRef = useRef<HTMLDivElement>(null)
  const labelElsRef = useRef<Map<string, HTMLButtonElement>>(new Map())
  const coreLabelRef = useRef<HTMLDivElement | null>(null)
  const ringLabelRefs = useRef<Array<HTMLDivElement | null>>([null, null, null])
  const [focusedId, setFocusedId] = useState<string | null>(null)
  const [localHoverId, setLocalHoverId] = useState<string | null>(null)

  const activeFocusId = localHoverId || hoveredStationId || focusedId

  // Build 3-Ring Latency Orbital Topology from real graph.stations & graph.fibers (globally adaptive!)
  const { placements, placementMap, bridges, totalDownBps, totalUpBps, radarLabels } = useMemo(() => {
    const realStations = graph.stations.filter((s) => !s.virtual)
    const fleetCenter = computeFleetDefaultCenter(graph.hubs)
    const ring1: BackboneStation[] = []
    const ring2: BackboneStation[] = []
    const ring3: BackboneStation[] = []

    const isNearCore = (s: BackboneStation) => {
      if (s.pingMs !== undefined && s.pingMs > 0) return s.pingMs < (graph.chinaCentric ? 85 : 65)
      if (graph.chinaCentric) {
        return ['HKG', 'MFM', 'TPE', 'TYO', 'OSA', 'SIN', 'SZX', 'CAN', 'SHA', 'BJS', 'ICN'].includes(s.code)
      }
      return greatCircleKm(s.baseCoords, fleetCenter) < 1800
    }

    const hasExplicitLanding = realStations.some((s) => s.category === 'residential' || s.category === 'landing')

    for (const s of realStations) {
      if (s.category === 'residential' || s.category === 'landing') {
        ring3.push(s)
      } else if (!hasExplicitLanding && s.pingMs !== undefined && s.pingMs >= 160) {
        ring3.push(s)
      } else if (isNearCore(s)) {
        ring1.push(s)
      } else {
        ring2.push(s)
      }
    }

    // Balance fallback: if all servers landed in ring2 (e.g., global fleet with no ping data yet), pull closest half to ring1
    if (ring1.length === 0 && ring2.length >= 2) {
      ring2.sort((a, b) => greatCircleKm(a.baseCoords, fleetCenter) - greatCircleKm(b.baseCoords, fleetCenter))
      const take = Math.max(1, Math.ceil(ring2.length / 2))
      ring1.push(...ring2.splice(0, take))
    }

    const summarizeRingRegions = (list: BackboneStation[], fallback: string): string => {
      const cities = [...new Set(list.map((s) => s.cityZh || s.city).filter(Boolean))]
      if (!cities.length) return fallback
      return cities.slice(0, 3).join(' / ') + (cities.length > 3 ? ' 等' : '')
    }
    const hasResidential = ring3.some((s) => s.category === 'residential')
    const computedLabels = {
      title: graph.chinaCentric ? '全球延迟星环雷达' : '全球节点延迟星环雷达',
      core: graph.chinaCentric ? '接入核心' : '全球骨干核心',
      r1Legend: `内轨 · 近端低延迟（${summarizeRingRegions(ring1, '低延迟核心')}）`,
      r2Legend: `中轨 · 跨洲骨干（${summarizeRingRegions(ring2, '跨洲中转')}）`,
      r3Legend: hasResidential ? '外轨 · 原生家宽 / 落地星群' : `外轨 · 远端 / 边缘节点（${summarizeRingRegions(ring3, '远端节点')}）`,
      r1Orbit: `内轨 · ${summarizeRingRegions(ring1, '近端核心')}`,
      r2Orbit: `中轨 · ${summarizeRingRegions(ring2, '跨洲骨干')}`,
      r3Orbit: hasResidential ? '外轨 · 原生家宽 / 落地星群' : '外轨 · 远端 / 边缘星群',
      r1Badge: '内轨核心',
      r2Badge: '中轨骨干',
      r3Badge: hasResidential ? '外轨落地' : '外轨边缘',
    }

    // Sort rings cleanly by region/city so same-region nodes cluster harmoniously
    const byRegion = (a: BackboneStation, b: BackboneStation) =>
      a.code.localeCompare(b.code) || (a.pingMs ?? 999) - (b.pingMs ?? 999)
    ring1.sort(byRegion)
    ring2.sort(byRegion)

    // Pre-index real upstream/downstream forward relationships from graph.fibers
    const upstreamMap = new Map<string, Set<string>>()
    const downstreamMap = new Map<string, Set<string>>()
    const fiberBetween = new Map<string, { latencyMs: number; chainName?: string }>()
    for (const f of graph.fibers) {
      if (f.chainNames.length === 0) continue
      const fromSt = graph.stationMap.get(f.fromId)
      const toSt = graph.stationMap.get(f.toId)
      if (!fromSt || !toSt || fromSt.virtual || toSt.virtual) continue
      if (!upstreamMap.has(toSt.id)) upstreamMap.set(toSt.id, new Set())
      upstreamMap.get(toSt.id)!.add(fromSt.id)
      if (!downstreamMap.has(fromSt.id)) downstreamMap.set(fromSt.id, new Set())
      downstreamMap.get(fromSt.id)!.add(toSt.id)
      fiberBetween.set(`${fromSt.id}->${toSt.id}`, { latencyMs: f.latencyMs, chainName: f.chainNames[0] })
    }

    const out: OrbitNodePlacement[] = []
    const pMap = new Map<string, OrbitNodePlacement>()

    const placeRing = (list: BackboneStation[], ring: 1 | 2 | 3, angleOffset: number) => {
      const r = RING_RADII[ring]
      list.forEach((st, i) => {
        const ang = angleOffset + (i / Math.max(1, list.length)) * Math.PI * 2
        const online = st.online && !cutIds.has(st.id)
        const mbps = ((st.uploadSpeed + st.downloadSpeed) * 8) / 1_000_000
        const prof = resolveStationCarrier(st)
        const y = ring === 1 ? 2.5 + (i % 2) * 3 : ring === 2 ? 6 + (i % 3) * 3.5 : -2 + (i % 3) * 3.5
        const colorHex = !online
          ? 0xf43f5e
          : prof.kind === 'iepl'
            ? 0x34d399
            : prof.kind === 'tri-premium'
              ? 0xf0cc82
              : st.category === 'residential'
                ? 0x10b981
                : 0x38bdf8
        const placement: OrbitNodePlacement = {
          station: st,
          ring,
          radius: r,
          angle: ang,
          y,
          pos: new THREE.Vector3(Math.cos(ang) * r, y, Math.sin(ang) * r),
          colorHex,
          online,
          mbps,
          upstreamIds: [...(upstreamMap.get(st.id) || [])],
          downstreamIds: [...(downstreamMap.get(st.id) || [])],
        }
        out.push(placement)
        pMap.set(st.id, placement)
      })
    }

    placeRing(ring1, 1, -Math.PI * 0.65)
    placeRing(ring2, 2, -Math.PI * 0.22)

    // Order Ring 3 landing/residential nodes around the angular position of their primary upstream relay!
    const ring3Sorted = [...ring3].sort((a, b) => {
      const upA = [...(upstreamMap.get(a.id) || [])][0]
      const upB = [...(upstreamMap.get(b.id) || [])][0]
      const angA = upA && pMap.has(upA) ? pMap.get(upA)!.angle : (a.code === 'TPE' || a.code === 'TYO' ? -2.2 : 0.4)
      const angB = upB && pMap.has(upB) ? pMap.get(upB)!.angle : (b.code === 'TPE' || b.code === 'TYO' ? -2.2 : 0.4)
      return angA - angB || a.code.localeCompare(b.code)
    })
    placeRing(ring3Sorted, 3, -Math.PI * 0.55)

    // Build luminous energy bridges:
    // - China Core (0,0,0) -> Ring 1 & Ring 2 relays/infra ONLY (enforcing NO mainland direct-to-landing!)
    // - Upstream Relay -> Downstream Landing/Residential bridges from real forward chains (or closest same-region relay fallback)
    const bridgeList: OrbitBridge[] = []
    const corePos = new THREE.Vector3(0, 0, 0)
    const addedKeys = new Set<string>()

    for (const node of out) {
      if (node.ring === 1 || node.ring === 2) {
        const prof = resolveStationCarrier(node.station)
        const kind: OrbitBridge['kind'] = !node.online
          ? 'offline'
          : prof.kind === 'iepl'
            ? 'iepl'
            : prof.kind === 'tri-premium'
              ? 'tri'
              : 'relay'
        bridgeList.push({
          id: `CORE->${node.station.id}`,
          fromId: 'CORE',
          toId: node.station.id,
          fromPos: corePos,
          toPos: node.pos,
          points3d: buildOrbitArc(corePos, node.pos, node.ring === 2 ? 22 : 11, 44),
          kind,
          latencyMs: node.station.pingMs,
          mbps: node.mbps,
        })
      }
    }

    // Real multi-hop forward bridges: show primary upstream bridge per landing by default (or ALL bridges when focused)
    for (const node of out) {
      if (node.upstreamIds.length > 0) {
        // Pick closest upstream relay as primary visual bridge so Ring 3 never turns into a dense spiderweb
        const sortedUps = [...node.upstreamIds]
          .map((id) => pMap.get(id))
          .filter((p): p is OrbitNodePlacement => Boolean(p))
          .sort((a, b) => a.pos.distanceTo(node.pos) - b.pos.distanceTo(node.pos))
        const picked = sortedUps.slice(0, node.ring === 3 ? 1 : 2)
        for (const up of picked) {
          const key = `${up.station.id}->${node.station.id}`
          if (addedKeys.has(key)) continue
          addedKeys.add(key)
          const meta = fiberBetween.get(key)
          bridgeList.push({
            id: key,
            fromId: up.station.id,
            toId: node.station.id,
            fromPos: up.pos,
            toPos: node.pos,
            points3d: buildOrbitArc(up.pos, node.pos, 10, 32),
            kind: !node.online || !up.online ? 'offline' : 'landing-bridge',
            latencyMs: meta?.latencyMs,
            chainName: meta?.chainName,
            mbps: Math.max(node.mbps, up.mbps * 0.5),
          })
        }
      } else if (node.ring === 3) {
        // Visually tether standalone landing to nearest healthy same-region relay (illustrating relay architecture)
        const relayPool = out.filter((p) => (p.ring === 1 || p.ring === 2) && p.online)
        const bestUp = relayPool.sort((a, b) => a.pos.distanceTo(node.pos) - b.pos.distanceTo(node.pos))[0]
        if (bestUp) {
          const key = `${bestUp.station.id}->${node.station.id}`
          if (!addedKeys.has(key)) {
            addedKeys.add(key)
            bridgeList.push({
              id: key,
              fromId: bestUp.station.id,
              toId: node.station.id,
              fromPos: bestUp.pos,
              toPos: node.pos,
              points3d: buildOrbitArc(bestUp.pos, node.pos, 9, 28),
              kind: !node.online ? 'offline' : 'landing-bridge',
              mbps: node.mbps,
            })
          }
        }
      }
    }

    const totalDown = realStations.reduce((acc, s) => acc + s.downloadSpeed, 0)
    const totalUp = realStations.reduce((acc, s) => acc + s.uploadSpeed, 0)
    return {
      placements: out,
      placementMap: pMap,
      bridges: bridgeList,
      totalDownBps: totalDown,
      totalUpBps: totalUp,
      radarLabels: computedLabels,
    }
  }, [graph, cutIds])

  // Compute highlighted connected chain for currently hovered/focused server
  const highlightSet = useMemo(() => {
    if (!activeFocusId) return null
    const ids = new Set<string>([activeFocusId, 'CORE'])
    const node = placementMap.get(activeFocusId)
    if (node) {
      for (const up of node.upstreamIds) {
        ids.add(up)
        const upNode = placementMap.get(up)
        if (upNode) upNode.upstreamIds.forEach((u2) => ids.add(u2))
      }
      for (const dn of node.downstreamIds) ids.add(dn)
    }
    return ids
  }, [activeFocusId, placementMap])

  const latestRef = useRef({ placements, bridges, highlightSet, autoOrbit })
  latestRef.current = { placements, bridges, highlightSet, autoOrbit }

  const dynamicGroupRef = useRef<THREE.Group | null>(null)
  const crystalMeshesRef = useRef<Array<{ mesh: THREE.Mesh; stationId: string }>>([])
  const shaderMatsRef = useRef<THREE.ShaderMaterial[]>([])
  const particleRef = useRef<{
    posAttr: THREE.BufferAttribute
    items: Array<{ pts: THREE.Vector3[]; speed: number; phase: number }>
  } | null>(null)
  const camRef = useRef({
    azimuth: 0.36,
    polar: 0.82,
    radius: radarRadiusForZoom(zoom),
    targetRadius: radarRadiusForZoom(zoom),
    velAz: 0,
    velPol: 0,
  })
  const dragRef = useRef<{
    id: number
    lx: number
    ly: number
    sx: number
    sy: number
    lastMoveTs: number
    moved: boolean
  } | null>(null)
  const lastReportedZoomRef = useRef(zoom)
  const suppressClickUntilRef = useRef(0)
  const onZoomChangeRef = useRef(onZoomChange)
  onZoomChangeRef.current = onZoomChange
  const onSelectStationRef = useRef(onSelectStation)
  onSelectStationRef.current = onSelectStation

  useEffect(() => {
    if (Math.abs(zoom - lastReportedZoomRef.current) > 0.005) {
      camRef.current.targetRadius = radarRadiusForZoom(zoom)
      lastReportedZoomRef.current = zoom
    }
  }, [zoom])

  useEffect(() => {
    if (resetSignal === 0) return
    camRef.current.azimuth = 0.36
    camRef.current.polar = 0.82
    camRef.current.targetRadius = radarRadiusForZoom(1.25)
    lastReportedZoomRef.current = 1.25
    camRef.current.velAz = 0
    camRef.current.velPol = 0
  }, [resetSignal])

  const rebuildRadarScene = () => {
    const group = dynamicGroupRef.current
    if (!group) return
    while (group.children.length > 0) {
      const ch = group.children[0]
      group.remove(ch)
      ch.traverse((o) => {
        const m = o as THREE.Mesh
        if (m.geometry) m.geometry.dispose()
        if (m.material) {
          if (Array.isArray(m.material)) m.material.forEach((mt) => mt.dispose())
          else m.material.dispose()
        }
      })
    }

    const { placements: nodes, bridges: brs, highlightSet: hi } = latestRef.current
    const mats: THREE.ShaderMaterial[] = []
    const crystals: Array<{ mesh: THREE.Mesh; stationId: string }> = []
    const pItems: Array<{ pts: THREE.Vector3[]; speed: number; phase: number; color: THREE.Color }> = []

    // 1. Orbiting Server 3D Crystal Nodes + Vertical Live Bandwidth Spires
    for (const node of nodes) {
      const isHi = !hi || hi.has(node.station.id)
      const scale = isHi ? 1 : 0.78
      const opacity = isHi ? 0.95 : 0.25

      // Faceted crystal geometry by role
      const geo =
        node.ring === 2
          ? new THREE.OctahedronGeometry(3.2 * scale, 0)
          : node.ring === 3
            ? new THREE.IcosahedronGeometry(2.6 * scale, 0)
            : new THREE.OctahedronGeometry(2.9 * scale, 0)
      const mat = new THREE.MeshStandardMaterial({
        color: node.colorHex,
        emissive: node.colorHex,
        emissiveIntensity: isHi ? 0.72 : 0.22,
        roughness: 0.22,
        metalness: 0.65,
        transparent: true,
        opacity,
      })
      const crystal = new THREE.Mesh(geo, mat)
      crystal.position.copy(node.pos)
      group.add(crystal)
      crystals.push({ mesh: crystal, stationId: node.station.id })

      // Orbital base halo ring directly on y=0 radar plane + vertical drop stem
      const stemGeo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(node.pos.x, 0, node.pos.z),
        node.pos,
      ])
      group.add(
        new THREE.Line(
          stemGeo,
          new THREE.LineBasicMaterial({ color: node.colorHex, transparent: true, opacity: isHi ? 0.34 : 0.08, depthWrite: false }),
        ),
      )

      // Live throughput vertical light spire rising above the crystal
      if (node.online) {
        const spireH = Math.min(18, 2.5 + Math.pow(node.mbps, 0.56) * 0.62)
        const spGeo = new THREE.CylinderGeometry(0.14, 0.45, spireH, 6)
        const spMat = new THREE.MeshBasicMaterial({
          color: node.colorHex,
          transparent: true,
          opacity: isHi ? 0.56 : 0.14,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        })
        const sp = new THREE.Mesh(spGeo, spMat)
        sp.position.set(node.pos.x, node.pos.y + spireH * 0.5 + 2.2, node.pos.z)
        group.add(sp)
      }

      // Subtle glowing ring halo around each crystal
      const ringGeo = new THREE.RingGeometry(4.2 * scale, 4.9 * scale, 24)
      const ringMat = new THREE.MeshBasicMaterial({
        color: node.colorHex,
        transparent: true,
        opacity: isHi ? 0.45 : 0.12,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      })
      const ringMesh = new THREE.Mesh(ringGeo, ringMat)
      ringMesh.position.set(node.pos.x, 0.15, node.pos.z)
      ringMesh.rotation.x = -Math.PI / 2
      group.add(ringMesh)
    }

    // 2. Luminous Energy Bridges (Core -> Relays, Relays -> Residential Landings)
    brs.forEach((br, idx) => {
      const isHi = !hi || (hi.has(br.fromId) && hi.has(br.toId))
      const isOffline = br.kind === 'offline'
      const [cStart, cMid, cEnd] = isOffline
        ? [0xf43f5e, 0xfb7185, 0xf43f5e]
        : br.kind === 'tri'
          ? [0x38bdf8, 0xa78bfa, 0xf0cc82]
          : br.kind === 'iepl'
            ? [0x10b981, 0x34d399, 0x6ee7b7]
            : br.kind === 'landing-bridge'
              ? [0x34d399, 0x38bdf8, 0x6ee7b7]
              : [0x0ea5e9, 0x38bdf8, 0x818cf8]

      const curve = new THREE.CatmullRomCurve3(br.points3d)
      const radius = isHi ? (br.kind === 'tri' ? 0.32 : 0.22) : 0.12
      const geo = new THREE.TubeGeometry(curve, 44, radius, 6, false)
      const mat = createRadarBeamMaterial(cStart, cMid, cEnd, {
        baseOpacity: isOffline ? (isHi ? 0.5 : 0.14) : isHi ? (hi ? 0.48 : 0.28) : 0.06,
        pulseStrength: isOffline ? 0 : isHi ? 1.05 : 0.2,
        speed: br.kind === 'iepl' ? 0.36 : br.kind === 'landing-bridge' ? 0.42 : 0.24,
        phase: (idx * 0.17) % 1,
        dashed: isOffline,
      })
      mats.push(mat)
      group.add(new THREE.Mesh(geo, mat))

      // Queue silky round GPU photon orbs along active/highlighted bridges
      if (!isOffline && isHi) {
        const count = br.kind === 'tri' ? 4 : 2
        const pCol = new THREE.Color(cMid)
        for (let k = 0; k < count; k++) {
          pItems.push({
            pts: br.points3d,
            speed: (br.kind === 'iepl' ? 0.34 : 0.22) + Math.min(0.16, br.mbps / 1200),
            phase: (k / count + idx * 0.11) % 1,
            color: pCol,
          })
        }
      }
    })

    if (pItems.length > 0) {
      const pos = new Float32Array(pItems.length * 3)
      const col = new Float32Array(pItems.length * 3)
      pItems.forEach((it, i) => {
        const pt = it.pts[0]
        pos[i * 3] = pt.x
        pos[i * 3 + 1] = pt.y
        pos[i * 3 + 2] = pt.z
        col[i * 3] = it.color.r
        col[i * 3 + 1] = it.color.g
        col[i * 3 + 2] = it.color.b
      })
      const pGeo = new THREE.BufferGeometry()
      const posAttr = new THREE.BufferAttribute(pos, 3)
      pGeo.setAttribute('position', posAttr)
      pGeo.setAttribute('color', new THREE.BufferAttribute(col, 3))
      group.add(
        new THREE.Points(
          pGeo,
          new THREE.PointsMaterial({
            size: 4.8,
            map: getOrbTexture(),
            vertexColors: true,
            transparent: true,
            opacity: 0.94,
            blending: THREE.AdditiveBlending,
            depthWrite: false,
          }),
        ),
      )
      particleRef.current = { posAttr, items: pItems.map(({ pts, speed, phase }) => ({ pts, speed, phase })) }
    } else {
      particleRef.current = null
    }

    crystalMeshesRef.current = crystals
    shaderMatsRef.current = mats
  }

  // Main 3D Orbital Radar WebGL Setup & 60fps Loop
  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    let renderer: THREE.WebGLRenderer
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: 'high-performance' })
    } catch {
      return
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2))
    const initW = container.clientWidth || 1280
    const initH = container.clientHeight || 760
    renderer.setSize(initW, initH, false)
    renderer.domElement.className = 'bb-canvas'
    container.insertBefore(renderer.domElement, container.firstChild)

    const scene = new THREE.Scene()
    scene.add(new THREE.AmbientLight(0xdbeafe, 0.9))
    const key = new THREE.DirectionalLight(0x7dd3fc, 1.8)
    key.position.set(120, 180, 140)
    scene.add(key)
    const rim = new THREE.DirectionalLight(0xf0cc82, 0.9)
    rim.position.set(-140, 60, -120)
    scene.add(rim)

    const camera = new THREE.PerspectiveCamera(42, initW / Math.max(1, initH), 1, 2000)

    // 1. Subtle Starfield Backdrop
    const sPos = new Float32Array(500 * 3)
    for (let i = 0; i < 500; i++) {
      const a = Math.sin(i * 12.9898) * 43758.5453
      const b = Math.sin(i * 78.233 + 1.3) * 24634.6345
      const th = (a - Math.floor(a)) * Math.PI * 2
      const ph = Math.acos(2 * (b - Math.floor(b)) - 1)
      const r = 460 + (i % 7) * 35
      sPos[i * 3] = r * Math.sin(ph) * Math.cos(th)
      sPos[i * 3 + 1] = r * Math.cos(ph)
      sPos[i * 3 + 2] = r * Math.sin(ph) * Math.sin(th)
    }
    const sGeo = new THREE.BufferGeometry()
    sGeo.setAttribute('position', new THREE.BufferAttribute(sPos, 3))
    scene.add(
      new THREE.Points(
        sGeo,
        new THREE.PointsMaterial({ color: 0x94a3b8, size: 1.7, transparent: true, opacity: 0.42, depthWrite: false }),
      ),
    )

    // 2. Engraved Concentric Latency Radar Floor (R=40, R=74, R=108 + radial spokes + rotating radar sweep)
    const floorGroup = new THREE.Group()
    const ringColors = [0x34d399, 0x38bdf8, 0xa78bfa]
    ;[RING_RADII[1], RING_RADII[2], RING_RADII[3]].forEach((radius, idx) => {
      const pts: THREE.Vector3[] = []
      for (let i = 0; i <= 128; i++) {
        const a = (i / 128) * Math.PI * 2
        pts.push(new THREE.Vector3(Math.cos(a) * radius, 0, Math.sin(a) * radius))
      }
      floorGroup.add(
        new THREE.Line(
          new THREE.BufferGeometry().setFromPoints(pts),
          new THREE.LineBasicMaterial({ color: ringColors[idx], transparent: true, opacity: 0.34, depthWrite: false }),
        ),
      )
      // Subtle translucent orbit band fill
      const bandGeo = new THREE.RingGeometry(radius - 1.2, radius + 1.2, 96)
      const bandMesh = new THREE.Mesh(
        bandGeo,
        new THREE.MeshBasicMaterial({
          color: ringColors[idx],
          transparent: true,
          opacity: 0.055,
          side: THREE.DoubleSide,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      )
      bandMesh.rotation.x = -Math.PI / 2
      floorGroup.add(bandMesh)
    })

    // Radial compass spokes (every 30 deg)
    const spokePts: THREE.Vector3[] = []
    for (let d = 0; d < 360; d += 30) {
      const a = (d * Math.PI) / 180
      spokePts.push(new THREE.Vector3(Math.cos(a) * 18, 0, Math.sin(a) * 18), new THREE.Vector3(Math.cos(a) * 124, 0, Math.sin(a) * 124))
    }
    floorGroup.add(
      new THREE.LineSegments(
        new THREE.BufferGeometry().setFromPoints(spokePts),
        new THREE.LineBasicMaterial({ color: 0x64748b, transparent: true, opacity: 0.14, depthWrite: false }),
      ),
    )

    // Rotating subtle radar sweep disc shader
    const sweepGeo = new THREE.CircleGeometry(124, 72)
    const sweepMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 } },
      vertexShader: `
        varying vec2 vPos;
        void main() {
          vPos = position.xy;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform float uTime;
        varying vec2 vPos;
        void main() {
          float r = length(vPos) / 124.0;
          if (r < 0.14 || r > 1.0) discard;
          float ang = atan(vPos.y, vPos.x);
          float head = mod(-uTime * 0.55, 6.2831853) - 3.1415926;
          float diff = mod(head - ang + 6.2831853, 6.2831853);
          float wedge = exp(-diff * 3.8) * smoothstep(0.0, 0.04, diff);
          float radialFade = smoothstep(0.14, 0.25, r) * smoothstep(1.0, 0.85, r);
          gl_FragColor = vec4(0.22, 0.74, 0.97, wedge * radialFade * 0.14);
        }
      `,
      transparent: true,
      side: THREE.DoubleSide,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    })
    const sweepMesh = new THREE.Mesh(sweepGeo, sweepMat)
    sweepMesh.rotation.x = -Math.PI / 2
    sweepMesh.position.y = -0.2
    floorGroup.add(sweepMesh)
    scene.add(floorGroup)

    // 3. Center Core — 「中国三网核心球」 (Faceted Obsidian Core + 3 Tilted Carrier Gyro Rings)
    const coreGroup = new THREE.Group()
    const coreMesh = new THREE.Mesh(
      new THREE.IcosahedronGeometry(10.5, 1),
      new THREE.MeshStandardMaterial({
        color: 0x0f1f38,
        emissive: 0x0ea5e9,
        emissiveIntensity: 0.48,
        roughness: 0.25,
        metalness: 0.75,
        flatShading: true,
      }),
    )
    coreGroup.add(coreMesh)
    const coreWire = new THREE.Mesh(
      new THREE.IcosahedronGeometry(11.1, 1),
      new THREE.MeshBasicMaterial({ color: 0x7dd3fc, wireframe: true, transparent: true, opacity: 0.28 }),
    )
    coreGroup.add(coreWire)

    const makeCarrierGyro = (radius: number, color: number, rx: number, rz: number) => {
      const m = new THREE.Mesh(
        new THREE.TorusGeometry(radius, 0.28, 12, 80),
        new THREE.MeshBasicMaterial({ color, transparent: true, opacity: 0.82, blending: THREE.AdditiveBlending, depthWrite: false }),
      )
      m.rotation.set(rx, 0, rz)
      return m
    }
    const gyroCT = makeCarrierGyro(15.2, 0x38bdf8, Math.PI * 0.42, 0.22)
    const gyroCU = makeCarrierGyro(17.2, 0xa78bfa, Math.PI * 0.56, -0.34)
    const gyroCM = makeCarrierGyro(19.2, 0xe8c47a, Math.PI * 0.34, 0.58)
    coreGroup.add(gyroCT, gyroCU, gyroCM)
    scene.add(coreGroup)

    // 4. Dynamic Group for Orbit Nodes & Bridges
    const dynGroup = new THREE.Group()
    dynamicGroupRef.current = dynGroup
    scene.add(dynGroup)
    rebuildRadarScene()

    const dom = renderer.domElement
    const raycaster = new THREE.Raycaster()
    const ndc = new THREE.Vector2()

    const applyRadarZoom = (rawZoom: number) => {
      const nextZoom = clampBackboneZoom(rawZoom, BACKBONE_ZOOM_MAX)
      camRef.current.targetRadius = radarRadiusForZoom(nextZoom)
      const rounded = Math.round(nextZoom * 100) / 100
      if (Math.abs(rounded - lastReportedZoomRef.current) >= 0.01) {
        lastReportedZoomRef.current = rounded
        onZoomChangeRef.current(rounded)
      }
    }

    const activePointers = new Map<number, { x: number; y: number }>()
    let pinchState: { dist: number; zoom: number } | null = null

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType === 'mouse' && e.button !== 0) return
      const targetEl = e.target as HTMLElement | null
      if (targetEl?.closest('.bb-radar-inspector')) return
      activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      if (activePointers.size === 2) {
        const [p1, p2] = [...activePointers.values()]
        pinchState = {
          dist: Math.max(10, Math.hypot(p2.x - p1.x, p2.y - p1.y)),
          zoom: radarZoomForRadius(camRef.current.targetRadius),
        }
        dragRef.current = null
        camRef.current.velAz = 0
        camRef.current.velPol = 0
        return
      }
      if (activePointers.size > 2) return
      dragRef.current = {
        id: e.pointerId,
        lx: e.clientX,
        ly: e.clientY,
        sx: e.clientX,
        sy: e.clientY,
        lastMoveTs: performance.now(),
        moved: false,
      }
      camRef.current.velAz = 0
      camRef.current.velPol = 0
    }
    const onPointerMove = (e: PointerEvent) => {
      if (activePointers.has(e.pointerId)) {
        activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY })
      }
      if (activePointers.size === 2 && pinchState) {
        const [p1, p2] = [...activePointers.values()]
        const dist = Math.max(10, Math.hypot(p2.x - p1.x, p2.y - p1.y))
        applyRadarZoom(pinchState.zoom * (dist / pinchState.dist))
        return
      }
      const d = dragRef.current
      if (!d || d.id !== e.pointerId) return
      const dx = e.clientX - d.lx
      const dy = e.clientY - d.ly
      d.lx = e.clientX
      d.ly = e.clientY
      d.lastMoveTs = performance.now()
      if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > 4.5) {
        d.moved = true
      }
      if (!d.moved) return
      const dAz = -dx * 0.0058
      const dPol = -dy * 0.0048
      camRef.current.azimuth += dAz
      camRef.current.polar = Math.max(0.28, Math.min(1.38, camRef.current.polar + dPol))
      camRef.current.velAz = Math.max(-0.045, Math.min(0.045, camRef.current.velAz * 0.55 + dAz * 0.45))
      camRef.current.velPol = Math.max(-0.035, Math.min(0.035, camRef.current.velPol * 0.55 + dPol * 0.45))
    }
    const onPointerUp = (e: PointerEvent) => {
      activePointers.delete(e.pointerId)
      if (activePointers.size < 2 && pinchState) {
        pinchState = null
        suppressClickUntilRef.current = performance.now() + 200
      }
      const d = dragRef.current
      if (!d || d.id !== e.pointerId) return
      const wasMoved = d.moved
      const idleMs = performance.now() - d.lastMoveTs
      dragRef.current = null
      if (idleMs > 60) {
        camRef.current.velAz = 0
        camRef.current.velPol = 0
      }
      if (wasMoved) {
        suppressClickUntilRef.current = performance.now() + 180
        return
      }
      const targetEl = e.target as HTMLElement | null
      if (targetEl?.closest('.bb-radar-node-pill, .bb-radar-inspector')) return

      // Direct 3D crystal raycast click!
      const rect = dom.getBoundingClientRect()
      ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1)
      raycaster.setFromCamera(ndc, camera)
      const hits = raycaster.intersectObjects(crystalMeshesRef.current.map((c) => c.mesh), false)
      if (hits.length > 0) {
        const hit = crystalMeshesRef.current.find((c) => c.mesh === hits[0].object)
        if (hit) {
          setFocusedId((prev) => (prev === hit.stationId ? null : hit.stationId))
          onSelectStationRef.current(hit.stationId)
          return
        }
      }
      setFocusedId(null)
      onSelectStationRef.current(null)
    }
    const onWheel = (e: WheelEvent) => {
      const targetEl = e.target as HTMLElement | null
      if (targetEl?.closest('.bb-radar-inspector')) return
      e.preventDefault()
      const curZoom = radarZoomForRadius(camRef.current.targetRadius)
      applyRadarZoom(curZoom * wheelZoomFactor(e))
    }
    type SafariGestureEvent = Event & { scale?: number }
    let gestureBaseZoom: number | null = null
    const onGestureStart = (e: Event) => {
      e.preventDefault()
      gestureBaseZoom = radarZoomForRadius(camRef.current.targetRadius)
    }
    const onGestureChange = (e: Event) => {
      e.preventDefault()
      if (activePointers.size >= 2) return
      const ge = e as SafariGestureEvent
      if (gestureBaseZoom !== null && typeof ge.scale === 'number' && Number.isFinite(ge.scale) && ge.scale > 0) {
        applyRadarZoom(gestureBaseZoom * ge.scale)
      }
    }
    const onGestureEnd = (e: Event) => {
      e.preventDefault()
      gestureBaseZoom = null
    }

    container.addEventListener('pointerdown', onPointerDown)
    window.addEventListener('pointermove', onPointerMove)
    window.addEventListener('pointerup', onPointerUp)
    window.addEventListener('pointercancel', onPointerUp)
    container.addEventListener('wheel', onWheel, { passive: false })
    container.addEventListener('gesturestart', onGestureStart, { passive: false } as AddEventListenerOptions)
    container.addEventListener('gesturechange', onGestureChange, { passive: false } as AddEventListenerOptions)
    container.addEventListener('gestureend', onGestureEnd, { passive: false } as AddEventListenerOptions)

    const tmpVec = new THREE.Vector3()
    const ringLabelPts = [
      new THREE.Vector3(0, 0.5, RING_RADII[1]),
      new THREE.Vector3(0, 0.5, RING_RADII[2]),
      new THREE.Vector3(0, 0.5, RING_RADII[3]),
    ]

    let raf = 0
    const animate = (now: number) => {
      const sec = now * 0.001
      const c = camRef.current
      c.radius += (c.targetRadius - c.radius) * 0.12
      if (!dragRef.current) {
        if (Math.hypot(c.velAz, c.velPol) > 0.0008) {
          c.azimuth += c.velAz
          c.polar = Math.max(0.28, Math.min(1.38, c.polar + c.velPol))
          c.velAz *= 0.92
          c.velPol *= 0.92
        } else if (latestRef.current.autoOrbit) {
          c.azimuth += 0.0022
        }
      }

      camera.position.set(
        c.radius * Math.sin(c.polar) * Math.sin(c.azimuth),
        c.radius * Math.cos(c.polar),
        c.radius * Math.sin(c.polar) * Math.cos(c.azimuth),
      )
      camera.lookAt(0, 3, 0)

      coreMesh.rotation.y = sec * 0.25
      coreWire.rotation.y = -sec * 0.18
      gyroCT.rotation.z = 0.22 + sec * 0.45
      gyroCU.rotation.z = -0.34 - sec * 0.36
      gyroCM.rotation.z = 0.58 + sec * 0.28
      sweepMat.uniforms.uTime.value = sec

      for (const m of shaderMatsRef.current) m.uniforms.uTime.value = sec

      const pStream = particleRef.current
      if (pStream) {
        const arr = pStream.posAttr.array as Float32Array
        for (let i = 0; i < pStream.items.length; i++) {
          const it = pStream.items[i]
          const t = (it.phase + sec * it.speed) % 1
          const maxIdx = it.pts.length - 1
          const f = t * maxIdx
          const i0 = Math.floor(f)
          const i1 = Math.min(maxIdx, i0 + 1)
          const frac = f - i0
          const a = it.pts[i0]
          const b = it.pts[i1]
          arr[i * 3] = a.x + (b.x - a.x) * frac
          arr[i * 3 + 1] = a.y + (b.y - a.y) * frac
          arr[i * 3 + 2] = a.z + (b.z - a.z) * frac
        }
        pStream.posAttr.needsUpdate = true
      }

      const cw = container.clientWidth || 1280
      const ch = container.clientHeight || 760
      if (Math.abs(camera.aspect - cw / Math.max(1, ch)) > 0.002) {
        camera.aspect = cw / Math.max(1, ch)
        camera.updateProjectionMatrix()
        renderer.setSize(cw, ch, false)
      }
      renderer.render(scene, camera)

      // Synchronous 0-lag DOM projection with greedy collision de-overlap so no two pills cover each other or the core!
      const placed: Array<{ x: number; y: number }> = []
      if (coreLabelRef.current) {
        tmpVec.set(0, -15, 0).project(camera)
        const cx = (tmpVec.x * 0.5 + 0.5) * cw
        const cy = (-tmpVec.y * 0.5 + 0.5) * ch
        coreLabelRef.current.style.transform = `translate3d(${cx.toFixed(1)}px, ${cy.toFixed(1)}px, 0) translate(-50%, -50%)`
        placed.push({ x: cx, y: cy })
      }

      ringLabelPts.forEach((pt, idx) => {
        const el = ringLabelRefs.current[idx]
        if (!el) return
        tmpVec.copy(pt).project(camera)
        const rx = (tmpVec.x * 0.5 + 0.5) * cw
        const ry = (-tmpVec.y * 0.5 + 0.5) * ch
        el.style.transform = `translate3d(${rx.toFixed(1)}px, ${ry.toFixed(1)}px, 0) translate(-50%, -50%)`
        el.style.opacity = tmpVec.z < 1 ? '0.88' : '0'
      })

      for (const node of latestRef.current.placements) {
        const el = labelElsRef.current.get(node.station.id)
        if (!el) continue
        tmpVec.copy(node.pos)
        tmpVec.y += 5.5
        tmpVec.project(camera)
        const sx = (tmpVec.x * 0.5 + 0.5) * cw
        let sy = (-tmpVec.y * 0.5 + 0.5) * ch
        // Gently nudge overlapping pill vertically so core & neighbor labels stay 100% crisp
        for (let tries = 0; tries < 4; tries++) {
          const hit = placed.some((p) => Math.abs(p.x - sx) < 116 && Math.abs(p.y - sy) < 23)
          if (!hit) break
          sy += tries % 2 === 0 ? -24 : 48
        }
        placed.push({ x: sx, y: sy })
        const vis = tmpVec.z < 1 && sx > 16 && sx < cw - 16 && sy > 20 && sy < ch - 18
        el.style.transform = `translate3d(${sx.toFixed(1)}px, ${sy.toFixed(1)}px, 0) translate(-50%, -100%)`
        el.style.opacity = vis ? '1' : '0'
        el.style.pointerEvents = vis ? 'auto' : 'none'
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
    }
    const ro = new ResizeObserver(handleResize)
    ro.observe(container)
    window.addEventListener('resize', handleResize)

    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
      window.removeEventListener('resize', handleResize)
      container.removeEventListener('pointerdown', onPointerDown)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerUp)
      container.removeEventListener('wheel', onWheel)
      container.removeEventListener('gesturestart', onGestureStart)
      container.removeEventListener('gesturechange', onGestureChange)
      container.removeEventListener('gestureend', onGestureEnd)
      renderer.dispose()
      if (dom.parentNode === container) container.removeChild(dom)
    }
  }, [])

  useEffect(() => {
    rebuildRadarScene()
  }, [placements, bridges, highlightSet])

  const focusedNode = activeFocusId ? placementMap.get(activeFocusId) ?? null : null
  const focusedProf = focusedNode ? resolveStationCarrier(focusedNode.station) : null

  return (
    <div ref={containerRef} className="bb-canvas-wrap bb-webgl-wrap bb-radar-wrap">
      {/* Top-Left Radar Orbital Legend */}
      <div className="bb-radar-legend bb-mono">
        <span className="rl-title"><Radio size={12} /> {radarLabels.title}</span>
        <span className="rl-item"><i style={{ background: '#34d399' }} />{radarLabels.r1Legend}</span>
        <span className="rl-item"><i style={{ background: '#38bdf8' }} />{radarLabels.r2Legend}</span>
        <span className="rl-item"><i style={{ background: '#a78bfa' }} />{radarLabels.r3Legend}</span>
      </div>

      {/* Synchronized 0-Lag Floating Labels */}
      <div className="bb-3d-badges" aria-label="3D 延迟星环节点">
        <div ref={coreLabelRef} className="bb-radar-core-pill bb-mono">
          <strong>{radarLabels.core}</strong>
          <span>↓ {formatSpeedCompact(totalDownBps)} · ↑ {formatSpeedCompact(totalUpBps)}</span>
        </div>

        <div ref={(el) => { ringLabelRefs.current[0] = el }} className="bb-radar-ring-tag is-r1 bb-mono">
          {radarLabels.r1Orbit}
        </div>
        <div ref={(el) => { ringLabelRefs.current[1] = el }} className="bb-radar-ring-tag is-r2 bb-mono">
          {radarLabels.r2Orbit}
        </div>
        <div ref={(el) => { ringLabelRefs.current[2] = el }} className="bb-radar-ring-tag is-r3 bb-mono">
          {radarLabels.r3Orbit}
        </div>

        {placements.map((node, idx) => {
          const isFocus = activeFocusId === node.station.id
          const isDim = !!highlightSet && !highlightSet.has(node.station.id)
          const label = displayStationName(node.station, privacyMode, idx)
          return (
            <button
              key={node.station.id}
              ref={(el) => {
                if (el) labelElsRef.current.set(node.station.id, el)
                else labelElsRef.current.delete(node.station.id)
              }}
              type="button"
              className={`bb-radar-node-pill ${!node.online ? 'is-down' : `is-r${node.ring}`} ${isFocus ? 'is-focus' : ''} ${isDim ? 'is-dim' : ''}`}
              onMouseEnter={() => {
                setLocalHoverId(node.station.id)
                onHoverStation(node.station.id)
              }}
              onMouseLeave={() => {
                setLocalHoverId((cur) => (cur === node.station.id ? null : cur))
                onHoverStation(null)
              }}
              onClick={(e) => {
                e.stopPropagation()
                if (performance.now() < suppressClickUntilRef.current) return
                const next = focusedId === node.station.id ? null : node.station.id
                setFocusedId(next)
                onSelectStation(next)
              }}
            >
              <span className="rn-flag">{countryFlag(node.station.country)}</span>
              <span className="rn-name">{label}</span>
              {node.ring !== 3 && node.station.pingMs && node.online && (
                <em className="bb-mono">{Math.round(node.station.pingMs)}ms</em>
              )}
              {node.ring === 3 && (
                <em className="bb-mono rn-role">{node.station.category === 'residential' ? '家宽' : '落地'}</em>
              )}
            </button>
          )
        })}
      </div>

      {/* Bottom-Left Interactive Inspector Card when hovering or selecting any Orbit Node */}
      {focusedNode && (
        <div className="bb-radar-inspector">
          <div className="bb-ri-head">
            <div className="bb-ri-title">
              <span>{countryFlag(focusedNode.station.country)}</span>
              <strong>{displayStationName(focusedNode.station, privacyMode, focusedNode.station.serverIndex ?? 0)}</strong>
              <span className={`bb-ri-ring bb-mono is-r${focusedNode.ring}`}>
                {focusedNode.ring === 1 ? radarLabels.r1Badge : focusedNode.ring === 2 ? radarLabels.r2Badge : radarLabels.r3Badge}
              </span>
            </div>
            {focusedId && (
              <button
                type="button"
                className="bb-ri-close"
                onClick={() => {
                  setFocusedId(null)
                  onSelectStation(null)
                }}
              >
                <X size={13} />
              </button>
            )}
          </div>

          {focusedProf && focusedProf.carriers.length > 0 && (
            <div className="bb-ri-carriers bb-mono">
              {focusedProf.carriers.map((c) => (
                <span key={c.code} style={{ '--chip-color': c.color } as React.CSSProperties}>
                  <i />
                  {c.shortPrefix} {/^(unknown|回程未知)$/i.test(c.routeType.trim()) ? '未知' : c.routeType}
                </span>
              ))}
            </div>
          )}

          <div className="bb-ri-metrics bb-mono">
            <span>延迟 <b>{focusedNode.online && focusedNode.station.pingMs ? `${focusedNode.station.pingMs.toFixed(1)} ms` : 'OFFLINE'}</b></span>
            <span>吞吐 <b>{formatSpeedCompact(focusedNode.station.uploadSpeed + focusedNode.station.downloadSpeed)}</b></span>
            <span>CPU <b>{Math.round(focusedNode.station.cpuPct ?? 0)}%</b></span>
          </div>

          {focusedNode.ring === 3 && (
            <div className="bb-ri-arch-note">
              <ShieldCheck size={12} />
              <span>通过上游中转专线桥接访问，保护原生 IP 不过墙</span>
            </div>
          )}

          <UnlockMicroBadges unlocks={focusedNode.station.server?.unlocks} compact />

          {focusedNode.station.serverIndex !== null && (
            <button
              type="button"
              className="bb-ri-detail-btn"
              onClick={() => openServerDetail(focusedNode.station.serverIndex!)}
            >
              <span>查看长周期延迟 / 晚高峰详情</span>
              <ExternalLink size={12} />
            </button>
          )}
        </div>
      )}
    </div>
  )
}
