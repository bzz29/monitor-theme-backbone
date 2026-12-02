import * as THREE from 'three'

/**
 * Link-as-traffic renderer (no lines).
 *
 * Each link is shown only by the packets travelling on it: small particles with short fading
 * trails moving along the real route, like a wind-flow map or live ship-traffic map. Nothing
 * static is drawn, so the route is perceived from motion. Busier routes (and shared trunks,
 * where several routes overlap) are naturally denser; a broken link stalls into slow red dots.
 */

export interface FlowRouteSpec {
  /** Route polyline on the sphere surface, origin → destination */
  pts: THREE.Vector3[]
  /** Number of particle heads on this route */
  count: number
  /** Particle colours (cycled, e.g. 电/联/移 carrier colours) */
  colors: number[]
  /** Peak opacity of particle heads */
  alpha: number
  /** Travel speed in world units per second */
  speed: number
  /** Fraction of particles travelling backwards (return traffic) */
  reverseFrac: number
  /** Max lateral spread from the route centre (world units) */
  spread: number
  /** Head size in CSS pixels */
  size: number
  /** Stable seed so rebuilds (hover etc.) never make particles jump */
  seed: string
  /** Parallel sub-lanes, one per colour (e.g. 3 carrier return paths). Default 1 */
  lanes?: number
  /** Packets per burst ("packet train"); traffic arrives in bursts, not as an even sprinkle. Default 1 */
  trainSize?: number
}

interface FlowRoute {
  pos: Float32Array
  side: Float32Array
  cum: Float32Array
  n: number
  len: number
}

export interface FlowSystem {
  points: THREE.Points
  material: THREE.ShaderMaterial
  posAttr: THREE.BufferAttribute
  routes: FlowRoute[]
  pRoute: Uint16Array
  pOffset: Float32Array
  pSpeed: Float32Array
  pLat: Float32Array
  trail: number
  trailGap: number
}

export const FLOW_TRAIL_SAMPLES = 8
const TRAIL_GAP = 0.34
const END_TAPER = 4.0
const TRAIN_GAP = 0.85
const HEAD_WHITE = 0.45

function hash01(str: string, k: number): number {
  let h = 2166136261 ^ k
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  h ^= h >>> 13
  h = Math.imul(h, 0x5bd1e995)
  h ^= h >>> 15
  return (h >>> 0) / 4294967296
}

function prepareRoute(pts: THREE.Vector3[]): FlowRoute {
  const n = pts.length
  const pos = new Float32Array(n * 3)
  const side = new Float32Array(n * 3)
  const cum = new Float32Array(n)
  const tangent = new THREE.Vector3()
  const up = new THREE.Vector3()
  const s = new THREE.Vector3()
  for (let i = 0; i < n; i++) {
    const p = pts[i]
    pos[i * 3] = p.x
    pos[i * 3 + 1] = p.y
    pos[i * 3 + 2] = p.z
    if (i > 0) cum[i] = cum[i - 1] + p.distanceTo(pts[i - 1])
    tangent.subVectors(pts[Math.min(n - 1, i + 1)], pts[Math.max(0, i - 1)]).normalize()
    up.copy(p).normalize()
    s.crossVectors(tangent, up)
    if (s.lengthSq() > 1e-10) s.normalize()
    side[i * 3] = s.x
    side[i * 3 + 1] = s.y
    side[i * 3 + 2] = s.z
  }
  return { pos, side, cum, n, len: cum[n - 1] }
}

export function buildFlowSystem(specs: FlowRouteSpec[], pixelRatio: number): FlowSystem | null {
  // Skip degenerate routes individually (e.g. a 1 km metro hop) instead of dropping the whole system
  const usable: FlowRouteSpec[] = []
  const routes: FlowRoute[] = []
  for (const sp of specs) {
    if (sp.pts.length < 2 || sp.count <= 0) continue
    const route = prepareRoute(sp.pts)
    if (!(route.len > 0.5)) continue
    usable.push(sp)
    routes.push(route)
  }
  if (usable.length === 0) return null

  const total = usable.reduce((acc, sp) => acc + sp.count, 0)
  const T = FLOW_TRAIL_SAMPLES
  const vCount = total * T
  const positions = new Float32Array(vCount * 3)
  const colors = new Float32Array(vCount * 3)
  const alphas = new Float32Array(vCount)
  const sizes = new Float32Array(vCount)
  const pRoute = new Uint16Array(total)
  const pOffset = new Float32Array(total)
  const pSpeed = new Float32Array(total)
  const pLat = new Float32Array(total)

  const c = new THREE.Color()
  const head = new THREE.Color()
  const white = new THREE.Color(0xffffff)
  let pi = 0
  usable.forEach((sp, ri) => {
    const route = routes[ri]
    const lanes = Math.max(1, sp.lanes ?? 1)
    const train = Math.max(1, sp.trainSize ?? 1)
    const laneGap = lanes > 1 ? (sp.spread * 1.5) / (lanes - 1) : 0
    const laneSpread = lanes > 1 ? sp.spread * 0.16 : sp.spread
    for (let k = 0; k < sp.count; k++) {
      const trainIdx = Math.floor(k / train)
      const j = k % train
      // One random draw per burst so its packets travel together
      const r1 = hash01(sp.seed, trainIdx * 4 + 1)
      const r2 = hash01(sp.seed, trainIdx * 4 + 2)
      const r3 = hash01(sp.seed, trainIdx * 4 + 3)
      const r4 = hash01(sp.seed, trainIdx * 4 + 4)
      const jitter = hash01(sp.seed, 100000 + k) * 2 - 1
      const reverse = r4 < sp.reverseFrac
      const dirSign = reverse ? -1 : 1
      const lane = trainIdx % lanes
      const laneCenter = lanes > 1 ? (lane - (lanes - 1) / 2) * laneGap : 0
      const u = r3 * 2 - 1
      pRoute[pi] = ri
      pOffset[pi] = r1 * route.len - dirSign * j * TRAIN_GAP
      pSpeed[pi] = sp.speed * (0.92 + r2 * 0.16) * dirSign
      // Bias toward the lane centre so each stream reads as a lane, not a smear
      pLat[pi] = laneCenter + u * Math.abs(u) * laneSpread + jitter * laneSpread * 0.25
      c.setHex(sp.colors[(lanes > 1 ? lane : trainIdx) % sp.colors.length])
      head.copy(c).lerp(white, HEAD_WHITE)
      const headAlpha = sp.alpha * (reverse ? 0.6 : 1)
      for (let t = 0; t < T; t++) {
        const v = pi * T + t
        const col = t === 0 ? head : c
        colors[v * 3] = col.r
        colors[v * 3 + 1] = col.g
        colors[v * 3 + 2] = col.b
        const f = 1 - t / T
        alphas[v] = headAlpha * Math.pow(f, 1.8)
        sizes[v] = sp.size * (t === 0 ? 1.15 : 0.4 + 0.5 * f)
      }
      pi++
    }
  })

  const geo = new THREE.BufferGeometry()
  const posAttr = new THREE.BufferAttribute(positions, 3)
  posAttr.setUsage(THREE.DynamicDrawUsage)
  geo.setAttribute('position', posAttr)
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3))
  geo.setAttribute('aAlpha', new THREE.BufferAttribute(alphas, 1))
  geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1))
  geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 140)

  const material = new THREE.ShaderMaterial({
    uniforms: {
      uPixelRatio: { value: pixelRatio },
      uZoom: { value: 1 },
    },
    vertexShader: `
      attribute vec3 color;
      attribute float aAlpha;
      attribute float aSize;
      uniform float uPixelRatio;
      uniform float uZoom;
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        vColor = color;
        vAlpha = aAlpha;
        vec4 mv = modelViewMatrix * vec4(position, 1.0);
        gl_Position = projectionMatrix * mv;
        gl_PointSize = aSize * uPixelRatio * (1.0 + 0.22 * log2(max(1.0, uZoom)));
      }
    `,
    fragmentShader: `
      varying vec3 vColor;
      varying float vAlpha;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        float a = vAlpha * (1.0 - smoothstep(0.32, 0.5, d));
        if (a < 0.01) discard;
        gl_FragColor = vec4(vColor, a);
      }
    `,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.NormalBlending,
  })

  const points = new THREE.Points(geo, material)
  points.frustumCulled = false
  points.renderOrder = 6
  return { points, material, posAttr, routes, pRoute, pOffset, pSpeed, pLat, trail: T, trailGap: TRAIL_GAP }
}

function sampleRoute(route: FlowRoute, s: number, lat: number, out: Float32Array, o: number): void {
  const { cum, pos, side, n, len } = route
  let lo = 0
  let hi = n - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (cum[mid] <= s) lo = mid
    else hi = mid
  }
  const seg = cum[hi] - cum[lo]
  const f = seg > 1e-6 ? (s - cum[lo]) / seg : 0
  const edge = Math.min(s, len - s)
  const x = Math.min(1, Math.max(0, edge / END_TAPER))
  const l = lat * x * x * (3 - 2 * x)
  const a = lo * 3
  const b = hi * 3
  out[o] = pos[a] + (pos[b] - pos[a]) * f + side[a] * l
  out[o + 1] = pos[a + 1] + (pos[b + 1] - pos[a + 1]) * f + side[a + 1] * l
  out[o + 2] = pos[a + 2] + (pos[b + 2] - pos[a + 2]) * f + side[a + 2] * l
}

/**
 * monitor 主题：放大后按同样的「地面速度」走，粒子在屏幕上会快到看不见、拖尾也散成远隔的点。
 * 时间和拖尾间距按这个系数随放大倍数缩小，屏幕上的速度和拖尾长度大致不变（1.5× 以内为 1，与原版相同）。
 */
export function flowTimeScale(zoom: number): number {
  return 1 / Math.pow(Math.max(1, zoom / 1.5), 0.9)
}

/**
 * @param timeSec the flow clock: real seconds slowed by flowTimeScale and accumulated by the caller,
 *   so positions stay continuous across rebuilds and zoom changes.
 */
export function updateFlowSystem(sys: FlowSystem, timeSec: number, zoom: number): void {
  const arr = sys.posAttr.array as Float32Array
  const { routes, pRoute, pOffset, pSpeed, pLat, trail } = sys
  const trailGap = sys.trailGap * flowTimeScale(zoom)
  const count = pRoute.length
  for (let i = 0; i < count; i++) {
    const route = routes[pRoute[i]]
    const len = route.len
    const spd = pSpeed[i]
    let s = (pOffset[i] + timeSec * spd) % len
    if (s < 0) s += len
    const dir = spd >= 0 ? 1 : -1
    const base = i * trail * 3
    for (let t = 0; t < trail; t++) {
      let st = s - dir * t * trailGap
      // Never wrap a trail across the route ends: collapse it into the head instead
      if (st < 0 || st > len) st = s
      sampleRoute(route, st, pLat[i], arr, base + t * 3)
    }
  }
  sys.posAttr.needsUpdate = true
  sys.material.uniforms.uZoom.value = zoom
}
