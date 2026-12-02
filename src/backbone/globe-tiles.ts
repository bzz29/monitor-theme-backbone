import * as THREE from 'three'

export type GlobeMapStyle = 'satellite' | 'dark' | 'voyager'

export const GLOBE_STYLE_STORAGE_KEY = 'mmwx_backbone_globe_map_style_v2'

export function readStoredGlobeMapStyle(): GlobeMapStyle {
  try {
    const q = new URLSearchParams(window.location.search).get('map')
    if (q === 'satellite' || q === 'dark' || q === 'voyager') return q
    const v = localStorage.getItem(GLOBE_STYLE_STORAGE_KEY)
    if (v === 'satellite' || v === 'dark' || v === 'voyager') return v
  } catch {
    /* ignore */
  }
  return 'satellite'
}

const ESRI_BASE = 'https://server.arcgisonline.com/ArcGIS/rest/services'

export function tileUrlForStyle(style: GlobeMapStyle, z: number, x: number, y: number): string {
  if (style === 'dark') {
    return `${ESRI_BASE}/Canvas/World_Dark_Gray_Base/MapServer/tile/${z}/${y}/${x}`
  }
  if (style === 'voyager') {
    return `${ESRI_BASE}/World_Street_Map/MapServer/tile/${z}/${y}/${x}`
  }
  return `${ESRI_BASE}/World_Imagery/MapServer/tile/${z}/${y}/${x}`
}

/** Optional transparent reference label overlay composited onto base tiles (zero extra geometry or draw calls). */
export function tileOverlayUrlForStyle(style: GlobeMapStyle, z: number, x: number, y: number): string | null {
  if (z < 3) return null
  if (style === 'dark') {
    return `${ESRI_BASE}/Canvas/World_Dark_Gray_Reference/MapServer/tile/${z}/${y}/${x}`
  }
  // Past level 16 the places layer is mostly shop / POI labels that turn close-ups into noise
  if (style === 'satellite' && z >= 4 && z <= 16) {
    return `${ESRI_BASE}/Reference/World_Boundaries_and_Places/MapServer/tile/${z}/${y}/${x}`
  }
  return null
}

/**
 * Choose target Slippy XYZ tile zoom level [3..9] for the current 3D globe zoom [0.75..24].
 * Base z=2 (16 tiles) stays pinned underneath as instant zero-hole global coverage while higher LODs stream in.
 */
export function desiredDetailTileZoom(cameraZoom: number): number {
  const z = Math.max(0.75, Number.isFinite(cameraZoom) ? cameraZoom : 1.18)
  // Up to level 18 (~150 m tiles) so the imagery stays sharp at the 6400× close-up
  return Math.max(3, Math.min(18, Math.round(Math.log2(Math.pow(z, 1.04) * 14.4))))
}

export function mercatorYToLatDeg(normY: number): number {
  return (Math.atan(Math.sinh(Math.PI * (1 - 2 * normY))) * 180) / Math.PI
}

export function tileBoundsLatLon(z: number, x: number, y: number): {
  lonMin: number
  lonMax: number
  latMin: number
  latMax: number
  centerLon: number
  centerLat: number
} {
  const n = 1 << z
  const lonMin = (x / n) * 360 - 180
  const lonMax = ((x + 1) / n) * 360 - 180
  const latMax = mercatorYToLatDeg(y / n)
  const latMin = mercatorYToLatDeg((y + 1) / n)
  return {
    lonMin,
    lonMax,
    latMin,
    latMax,
    centerLon: (lonMin + lonMax) * 0.5,
    centerLat: mercatorYToLatDeg((y + 0.5) / n),
  }
}

export function latLonToSphereVec3(lon: number, lat: number, r: number, target = new THREE.Vector3()): THREE.Vector3 {
  const phi = ((90 - lat) * Math.PI) / 180
  const theta = ((lon + 180) * Math.PI) / 180
  target.set(-r * Math.sin(phi) * Math.cos(theta), r * Math.cos(phi), r * Math.sin(phi) * Math.sin(theta))
  return target
}

/**
 * Build an exact Web-Mercator-mapped curved spherical patch mesh for Slippy XYZ tile (z, x, y).
 * Subdivision density keeps chord sagitta <= 0.030 units at all zoom levels so tiles NEVER dip below the base sphere.
 */
export function buildTileSphereGeometry(z: number, x: number, y: number, radius: number): THREE.BufferGeometry {
  const segs = z <= 2 ? 32 : z === 3 ? 16 : z === 4 ? 10 : z === 5 ? 8 : 6
  const n = 1 << z
  const vertCount = (segs + 1) * (segs + 1)
  const positions = new Float32Array(vertCount * 3)
  const normals = new Float32Array(vertCount * 3)
  const uvs = new Float32Array(vertCount * 2)
  const indices: number[] = []
  const tmp = new THREE.Vector3()

  let ptr = 0
  let uvPtr = 0
  for (let j = 0; j <= segs; j++) {
    const vFrac = j / segs
    const lat = mercatorYToLatDeg((y + vFrac) / n)
    const vTex = 1 - vFrac
    for (let i = 0; i <= segs; i++) {
      const uFrac = i / segs
      const lon = ((x + uFrac) / n) * 360 - 180
      latLonToSphereVec3(lon, lat, radius, tmp)
      positions[ptr] = tmp.x
      positions[ptr + 1] = tmp.y
      positions[ptr + 2] = tmp.z
      const invLen = 1 / radius
      normals[ptr] = tmp.x * invLen
      normals[ptr + 1] = tmp.y * invLen
      normals[ptr + 2] = tmp.z * invLen
      ptr += 3
      uvs[uvPtr] = uFrac
      uvs[uvPtr + 1] = vTex
      uvPtr += 2
    }
  }

  const row = segs + 1
  for (let j = 0; j < segs; j++) {
    for (let i = 0; i < segs; i++) {
      const a = j * row + i
      const b = a + 1
      const c = a + row
      const d = c + 1
      // Outward-facing CCW winding matching latLonToSphereVec3 right-handed basis: (c - a) x (b - a) points outward
      indices.push(a, c, b, b, c, d)
    }
  }

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3))
  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2))
  geo.setIndex(indices)
  geo.computeBoundingSphere()
  return geo
}

export interface TileCoord {
  z: number
  x: number
  y: number
  distSq: number
}

/**
 * Compute front-facing, camera-frustum-visible tiles at zoom level `z` using recursive quadtree descent
 * from z=2 so even z=9 (262,144 total tiles) evaluates in <0.25ms.
 */
export function computeVisibleTiles(
  camera: THREE.PerspectiveCamera,
  targetZ: number,
  radius: number,
  maxTiles = 36,
): TileCoord[] {
  const camPos = camera.position
  const camDist = camPos.length()
  const camDir = camPos.clone().normalize()
  // Exact geometric horizon cosine = R / camDist, with gentle angular margin so limb tiles preload smoothly
  const horizonCos = Math.max(-0.15, radius / Math.max(radius + 0.5, camDist) - 0.14)

  camera.updateMatrixWorld()
  const projScreen = new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
  const frustum = new THREE.Frustum().setFromProjectionMatrix(projScreen)
  const samplePt = new THREE.Vector3()
  const sampleNorm = new THREE.Vector3()
  const sphere = new THREE.Sphere()

  const tileMightBeVisible = (z: number, x: number, y: number): { visible: boolean; distSq: number } => {
    const b = tileBoundsLatLon(z, x, y)
    const center = latLonToSphereVec3(b.centerLon, b.centerLat, radius, new THREE.Vector3())
    const nw = latLonToSphereVec3(b.lonMin, b.latMax, radius, new THREE.Vector3())
    const ne = latLonToSphereVec3(b.lonMax, b.latMax, radius, new THREE.Vector3())
    const sw = latLonToSphereVec3(b.lonMin, b.latMin, radius, new THREE.Vector3())
    const se = latLonToSphereVec3(b.lonMax, b.latMin, radius, new THREE.Vector3())

    let maxDot = -2
    let tileRad = 0
    for (const pt of [center, nw, ne, sw, se]) {
      sampleNorm.copy(pt).normalize()
      const d = sampleNorm.dot(camDir)
      if (d > maxDot) maxDot = d
      const sep = pt.distanceTo(center)
      if (sep > tileRad) tileRad = sep
    }
    const angularMargin = Math.min(0.45, (tileRad / radius) * 1.15)
    if (maxDot < horizonCos - angularMargin) return { visible: false, distSq: Infinity }

    sphere.center.copy(center)
    sphere.radius = tileRad * 1.25
    if (!frustum.intersectsSphere(sphere)) return { visible: false, distSq: Infinity }

    samplePt.copy(center).normalize()
    const angDist = 1 - samplePt.dot(camDir)
    return { visible: true, distSq: angDist }
  }

  let frontier: TileCoord[] = []
  for (let x = 0; x < 4; x++) {
    for (let y = 0; y < 4; y++) {
      const chk = tileMightBeVisible(2, x, y)
      if (chk.visible) frontier.push({ z: 2, x, y, distSq: chk.distSq })
    }
  }

  for (let curZ = 2; curZ < targetZ; curZ++) {
    const next: TileCoord[] = []
    for (const t of frontier) {
      const cx = t.x * 2
      const cy = t.y * 2
      for (let dx = 0; dx < 2; dx++) {
        for (let dy = 0; dy < 2; dy++) {
          const chk = tileMightBeVisible(curZ + 1, cx + dx, cy + dy)
          if (chk.visible) next.push({ z: curZ + 1, x: cx + dx, y: cy + dy, distSq: chk.distSq })
        }
      }
    }
    frontier = next
    if (frontier.length === 0) break
  }

  frontier.sort((a, b) => a.distSq - b.distSq)
  return frontier.slice(0, maxTiles)
}

function createTileShaderMaterial(
  tex: THREE.Texture,
  sunDir: THREE.Vector3,
  dayNight: boolean,
  style: GlobeMapStyle,
): THREE.ShaderMaterial {
  // Subtle midnight-sapphire color grading for Dark Gray Canvas so it harmonizes with deep-space UI
  const tint =
    style === 'dark'
      ? new THREE.Vector3(0.76, 0.90, 1.14)
      : style === 'satellite'
        ? new THREE.Vector3(1.02, 1.03, 1.05)
        : new THREE.Vector3(0.98, 0.99, 1.0)

  return new THREE.ShaderMaterial({
    uniforms: {
      uTileTex: { value: tex },
      uSunDir: { value: sunDir.clone() },
      uDayNight: { value: dayNight ? 1.0 : 0.0 },
      uOpacity: { value: 0.0 },
      uTint: { value: tint },
      // Linear-space multipliers (output goes through #include <colorspace_fragment> for true sRGB fidelity)
      uNightFloor: { value: style === 'dark' ? 0.56 : style === 'satellite' ? 0.30 : 0.34 },
      uDayGain: { value: style === 'satellite' ? 1.12 : style === 'voyager' ? 0.96 : 1.18 },
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      void main() {
        vUv = uv;
        vWorldNormal = normalize((modelMatrix * vec4(normal, 0.0)).xyz);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D uTileTex;
      uniform vec3 uSunDir;
      uniform float uDayNight;
      uniform float uOpacity;
      uniform vec3 uTint;
      uniform float uNightFloor;
      uniform float uDayGain;
      varying vec2 vUv;
      varying vec3 vWorldNormal;
      void main() {
        vec4 texel = texture2D(uTileTex, vUv);
        vec3 col = texel.rgb * uTint;
        if (uDayNight > 0.5) {
          float ndl = dot(normalize(vWorldNormal), normalize(uSunDir));
          float dayF = smoothstep(-0.18, 0.22, ndl);
          float lit = mix(uNightFloor, uDayGain, dayF);
          col *= lit;
          // Subtle cool night atmosphere fill + warm golden-rose twilight ribbon along terminator
          col += vec3(0.004, 0.011, 0.028) * (1.0 - dayF);
          float tw = exp(-pow(ndl * 4.8, 2.0));
          col += vec3(0.08, 0.028, 0.012) * tw;
        } else {
          col *= uDayGain;
        }
        gl_FragColor = vec4(col, texel.a * uOpacity);
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
  })
}

function buildPolarCapGeometry(north: boolean, radius: number): THREE.BufferGeometry {
  const segs = 48
  const rings = 4
  const edgeLat = north ? 85.05112878 : -85.05112878
  const poleLat = north ? 90 : -90
  const positions: number[] = []
  const normals: number[] = []
  const indices: number[] = []
  const tmp = new THREE.Vector3()

  for (let r = 0; r <= rings; r++) {
    const t = r / rings
    const lat = edgeLat + (poleLat - edgeLat) * t
    for (let i = 0; i <= segs; i++) {
      const lon = (i / segs) * 360 - 180
      latLonToSphereVec3(lon, lat, radius, tmp)
      positions.push(tmp.x, tmp.y, tmp.z)
      normals.push(tmp.x / radius, tmp.y / radius, tmp.z / radius)
    }
  }
  const row = segs + 1
  for (let r = 0; r < rings; r++) {
    for (let i = 0; i < segs; i++) {
      const a = r * row + i
      const b = a + 1
      const c = a + row
      const d = c + 1
      if (north) indices.push(a, b, c, b, d, c)
      else indices.push(a, c, b, b, c, d)
    }
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
  geo.setIndex(indices)
  return geo
}

function polarCapColorForStyle(style: GlobeMapStyle, north: boolean): THREE.Color {
  if (style === 'voyager') return new THREE.Color(north ? '#b3d9ef' : '#eae7df')
  if (style === 'dark') return new THREE.Color(north ? '#1b2430' : '#2c3645')
  return new THREE.Color(north ? '#102a43' : '#cfdbe6')
}

function createPolarCapMaterial(
  color: THREE.Color,
  sunDir: THREE.Vector3,
  dayNight: boolean,
  style: GlobeMapStyle,
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: color.clone() },
      uSunDir: { value: sunDir.clone() },
      uDayNight: { value: dayNight ? 1.0 : 0.0 },
      uNightFloor: { value: style === 'dark' ? 0.56 : style === 'satellite' ? 0.30 : 0.34 },
      uDayGain: { value: style === 'satellite' ? 1.12 : style === 'voyager' ? 0.96 : 1.18 },
    },
    vertexShader: `
      varying vec3 vWorldNormal;
      void main() {
        vWorldNormal = normalize((modelMatrix * vec4(normal, 0.0)).xyz);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform vec3 uSunDir;
      uniform float uDayNight;
      uniform float uNightFloor;
      uniform float uDayGain;
      varying vec3 vWorldNormal;
      void main() {
        vec3 col = uColor;
        if (uDayNight > 0.5) {
          float ndl = dot(normalize(vWorldNormal), normalize(uSunDir));
          float dayF = smoothstep(-0.18, 0.22, ndl);
          col *= mix(uNightFloor, uDayGain, dayF);
          col += vec3(0.004, 0.011, 0.028) * (1.0 - dayF);
          float tw = exp(-pow(ndl * 4.8, 2.0));
          col += vec3(0.08, 0.028, 0.012) * tw;
        } else {
          col *= uDayGain;
        }
        gl_FragColor = vec4(col, 1.0);
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    depthWrite: false,
  })
}

/** A mostly flat light-grey tile: Esri's "Map data not yet available" placeholder rather than imagery. */
function looksLikePlaceholderTile(img: HTMLImageElement): boolean {
  const c = document.createElement('canvas')
  c.width = 32
  c.height = 32
  const ctx = c.getContext('2d', { willReadFrequently: true })
  if (!ctx) return false
  ctx.drawImage(img, 0, 0, 32, 32)
  let d: Uint8ClampedArray
  try {
    d = ctx.getImageData(0, 0, 32, 32).data
  } catch {
    return false
  }
  let grey = 0
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], g = d[i + 1], b = d[i + 2]
    if (Math.max(r, g, b) - Math.min(r, g, b) <= 8 && r >= 170 && r <= 240) grey++
  }
  return grey / (d.length / 4) > 0.85
}

/**
 * Esri's World_Boundaries_and_Places draws borders, including maritime ones such as the Hong Kong –
 * Shenzhen line across Deep Bay, as a wide translucent stroke in one colour (179,163,145 at ~50 %).
 * From level 10 on, and when a coarser tile is magnified close up, that stroke reads as a grey band
 * across the imagery, so it is removed there; place names are other colours and stay.
 */
function withoutBoundaryBands(img: HTMLImageElement): HTMLCanvasElement | HTMLImageElement {
  const c = document.createElement('canvas')
  c.width = img.naturalWidth
  c.height = img.naturalHeight
  const ctx = c.getContext('2d', { willReadFrequently: true })
  if (!ctx) return img
  ctx.drawImage(img, 0, 0)
  let data: ImageData
  try {
    data = ctx.getImageData(0, 0, c.width, c.height)
  } catch {
    return img // cross-origin data not readable: keep the overlay as it is
  }
  const d = data.data
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] > 0 && Math.abs(d[i] - 179) <= 10 && Math.abs(d[i + 1] - 163) <= 10 && Math.abs(d[i + 2] - 145) <= 10) {
      d[i + 3] = 0
    }
  }
  ctx.putImageData(data, 0, 0)
  return c
}

interface CachedTileEntry {
  key: string
  style: GlobeMapStyle
  z: number
  x: number
  y: number
  mesh: THREE.Mesh
  mat: THREE.ShaderMaterial
  tex: THREE.Texture
  loadedAt: number
  lastUsed: number
}

export class GlobeTileManager {
  readonly group = new THREE.Group()
  private style: GlobeMapStyle
  private dayNight: boolean
  private sunDir: THREE.Vector3
  private baseRadius: number
  private maxAnisotropy: number
  private tiles = new Map<string, CachedTileEntry>()
  private loading = new Map<string, HTMLImageElement[]>()
  private failed = new Map<string, number>()
  private desiredKeys = new Set<string>()
  private disposed = false
  private lastScanAt = 0
  private lastScanPos = new THREE.Vector3(Infinity, Infinity, Infinity)
  private lastScanZ = -1
  private northCap: { mesh: THREE.Mesh; mat: THREE.ShaderMaterial }
  private southCap: { mesh: THREE.Mesh; mat: THREE.ShaderMaterial }
  private readonly maxCache = 480
  private readonly maxConcurrent = 16

  constructor(opts: {
    style: GlobeMapStyle
    dayNight: boolean
    sunDir: THREE.Vector3
    baseRadius: number
    maxAnisotropy: number
  }) {
    this.style = opts.style
    this.dayNight = opts.dayNight
    this.sunDir = opts.sunDir.clone()
    this.baseRadius = opts.baseRadius
    this.maxAnisotropy = Math.min(8, Math.max(1, opts.maxAnisotropy))

    const nMat = createPolarCapMaterial(polarCapColorForStyle(this.style, true), this.sunDir, this.dayNight, this.style)
    const nMesh = new THREE.Mesh(buildPolarCapGeometry(true, this.baseRadius), nMat)
    nMesh.renderOrder = -19
    this.group.add(nMesh)
    this.northCap = { mesh: nMesh, mat: nMat }

    const sMat = createPolarCapMaterial(polarCapColorForStyle(this.style, false), this.sunDir, this.dayNight, this.style)
    const sMesh = new THREE.Mesh(buildPolarCapGeometry(false, this.baseRadius), sMat)
    sMesh.renderOrder = -19
    this.group.add(sMesh)
    this.southCap = { mesh: sMesh, mat: sMat }

    this.preloadBaseShell()
  }

  private tileKey(style: GlobeMapStyle, z: number, x: number, y: number): string {
    return `${style}:${z}/${x}/${y}`
  }

  private preloadBaseShell() {
    for (let x = 0; x < 4; x++) {
      for (let y = 0; y < 4; y++) {
        this.requestTile(this.style, 2, x, y)
      }
    }
  }

  setStyle(nextStyle: GlobeMapStyle) {
    if (this.style === nextStyle) return
    this.style = nextStyle
    for (const imgs of this.loading.values()) {
      for (const img of imgs) {
        img.onload = null
        img.onerror = null
        img.src = ''
      }
    }
    this.loading.clear()
    this.failed.clear()
    for (const entry of this.tiles.values()) {
      entry.mesh.visible = entry.style === nextStyle && entry.z === 2
    }
    const nightFloor = nextStyle === 'dark' ? 0.56 : nextStyle === 'satellite' ? 0.30 : 0.34
    const dayGain = nextStyle === 'satellite' ? 1.12 : nextStyle === 'voyager' ? 0.96 : 1.18
    this.northCap.mat.uniforms.uColor.value.copy(polarCapColorForStyle(nextStyle, true))
    this.northCap.mat.uniforms.uNightFloor.value = nightFloor
    this.northCap.mat.uniforms.uDayGain.value = dayGain
    this.southCap.mat.uniforms.uColor.value.copy(polarCapColorForStyle(nextStyle, false))
    this.southCap.mat.uniforms.uNightFloor.value = nightFloor
    this.southCap.mat.uniforms.uDayGain.value = dayGain
    this.lastScanZ = -1
    this.preloadBaseShell()
  }

  setDayNight(enabled: boolean) {
    this.dayNight = enabled
    const val = enabled ? 1.0 : 0.0
    this.northCap.mat.uniforms.uDayNight.value = val
    this.southCap.mat.uniforms.uDayNight.value = val
    for (const entry of this.tiles.values()) {
      entry.mat.uniforms.uDayNight.value = val
    }
  }

  private requestTile(style: GlobeMapStyle, z: number, x: number, y: number) {
    if (this.disposed) return
    const key = this.tileKey(style, z, x, y)
    const existing = this.tiles.get(key)
    if (existing) {
      existing.lastUsed = performance.now()
      return
    }
    if (this.loading.has(key)) return
    const failTs = this.failed.get(key)
    if (failTs && performance.now() - failTs < 30_000) return
    if (z > 2 && this.loading.size >= this.maxConcurrent) return

    const baseImg = new Image()
    baseImg.crossOrigin = 'anonymous'
    baseImg.decoding = 'async'
    const tracked: HTMLImageElement[] = [baseImg]
    this.loading.set(key, tracked)

    const overlayUrl = tileOverlayUrlForStyle(style, z, x, y)
    let overlayImg: HTMLImageElement | null = null
    let overlayLoaded = false

    const compositeOnCanvas = (canvas: HTMLCanvasElement, bImg: HTMLImageElement, oImg: HTMLImageElement | null) => {
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.clearRect(0, 0, canvas.width, canvas.height)
      ctx.drawImage(bImg, 0, 0, canvas.width, canvas.height)
      if (oImg && oImg.naturalWidth > 0) {
        ctx.save()
        ctx.globalAlpha = style === 'satellite' ? 0.82 : 0.92
        ctx.drawImage(style === 'satellite' && z >= 10 ? withoutBoundaryBands(oImg) : oImg, 0, 0, canvas.width, canvas.height)
        ctx.restore()
      }
    }

    let createdCanvas: HTMLCanvasElement | null = null
    let createdTex: THREE.Texture | null = null

    baseImg.onload = () => {
      this.loading.delete(key)
      if (this.disposed || style !== this.style) return
      // Where Esri has no imagery that deep it serves a grey "Map data not yet available" tile:
      // treat it as missing so the coarser tile underneath stays visible.
      if (style === 'satellite' && z >= 14 && looksLikePlaceholderTile(baseImg)) {
        this.failed.set(key, performance.now())
        return
      }

      let tex: THREE.Texture
      if (overlayUrl) {
        const c = document.createElement('canvas')
        c.width = baseImg.naturalWidth || 256
        c.height = baseImg.naturalHeight || 256
        compositeOnCanvas(c, baseImg, overlayLoaded ? overlayImg : null)
        createdCanvas = c
        tex = new THREE.CanvasTexture(c)
      } else {
        tex = new THREE.Texture(baseImg)
      }
      createdTex = tex
      tex.colorSpace = THREE.SRGBColorSpace
      tex.wrapS = THREE.ClampToEdgeWrapping
      tex.wrapT = THREE.ClampToEdgeWrapping
      tex.generateMipmaps = true
      tex.minFilter = THREE.LinearMipmapLinearFilter
      tex.magFilter = THREE.LinearFilter
      tex.anisotropy = this.maxAnisotropy
      tex.needsUpdate = true

      // monitor 主题：所有级别的瓦片放在同一半径上。原版每级抬高 0.016（约 1 km），在 24× 以内看不出，
      // 但放大到城市级时相机只在几十公里高，不同级别的瓦片因视差对不齐，接缝处露出底下最粗的一层，
      // 成了一条灰带。瓦片不写深度，谁在上面只看 renderOrder（级别越高越晚画），不需要靠半径分层。
      const layerRadius = this.baseRadius
      const geo = buildTileSphereGeometry(z, x, y, layerRadius)
      const mat = createTileShaderMaterial(tex, this.sunDir, this.dayNight, style)
      const mesh = new THREE.Mesh(geo, mat)
      // Render strictly after opaque base sphere and strictly before transparent cables/spires/rings/atmosphere
      mesh.renderOrder = -20 + z
      mesh.visible = z === 2 || this.desiredKeys.has(key)

      const now = performance.now()
      this.group.add(mesh)
      this.tiles.set(key, { key, style, z, x, y, mesh, mat, tex, loadedAt: now, lastUsed: now })
      this.evictIfNeeded()
    }

    baseImg.onerror = () => {
      this.loading.delete(key)
      this.failed.set(key, performance.now())
    }

    baseImg.src = tileUrlForStyle(style, z, x, y)

    if (overlayUrl) {
      overlayImg = new Image()
      overlayImg.crossOrigin = 'anonymous'
      overlayImg.decoding = 'async'
      tracked.push(overlayImg)
      overlayImg.onload = () => {
        overlayLoaded = true
        if (this.disposed || style !== this.style) return
        if (createdCanvas && createdTex && baseImg.complete && baseImg.naturalWidth > 0) {
          compositeOnCanvas(createdCanvas, baseImg, overlayImg)
          createdTex.needsUpdate = true
        }
      }
      overlayImg.onerror = () => {
        /* overlay is purely decorative; base map tile already displays cleanly */
      }
      overlayImg.src = overlayUrl
    }
  }

  private evictIfNeeded() {
    if (this.tiles.size <= this.maxCache) return
    const candidates = [...this.tiles.values()]
      .filter((e) => !(e.style === this.style && (e.z === 2 || this.desiredKeys.has(e.key))))
      .sort((a, b) => a.lastUsed - b.lastUsed)

    for (const c of candidates) {
      if (this.tiles.size <= this.maxCache) break
      this.group.remove(c.mesh)
      c.mesh.geometry.dispose()
      c.mat.dispose()
      c.tex.dispose()
      this.tiles.delete(c.key)
    }
  }

  /**
   * @param viewportW,viewportH canvas size in CSS pixels. The detail level is chosen so its tiles show
   * at roughly 120–250 px, so covering the screen takes about (W/120 + 2) × (H/120 + 2) of them; a
   * fixed 36 left the edges of the view on coarse, magnified tiles when zoomed in.
   */
  update(camera: THREE.PerspectiveCamera, cameraZoom: number, now: number, viewportW = 1280, viewportH = 760) {
    if (this.disposed) return

    const detailBudget = Math.max(44, Math.min(240, Math.ceil((viewportW / 120 + 2) * (viewportH / 120 + 2))))
    const parentBudget = Math.ceil(detailBudget / 3) + 4
    const grandBudget = Math.ceil(detailBudget / 10) + 4
    const detailZ = desiredDetailTileZoom(cameraZoom)
    const moved = camera.position.distanceToSquared(this.lastScanPos) > 0.08
    if (now - this.lastScanAt > 100 && (moved || detailZ !== this.lastScanZ || this.loading.size < 6)) {
      this.lastScanAt = now
      this.lastScanPos.copy(camera.position)
      this.lastScanZ = detailZ

      const nextDesired = new Set<string>()
      for (let x = 0; x < 4; x++) {
        for (let y = 0; y < 4; y++) {
          const k = this.tileKey(this.style, 2, x, y)
          nextDesired.add(k)
          this.requestTile(this.style, 2, x, y)
        }
      }

      if (detailZ > 2) {
        // Coarser layers underneath cover the whole view first, so a detail tile that is still
        // loading (or past the budget) falls back to one or two levels coarser, never to z=2.
        const fallbacks: Array<[number, number]> = []
        if (detailZ >= 5) fallbacks.push([detailZ - 2, grandBudget])
        if (detailZ >= 4) fallbacks.push([detailZ - 1, parentBudget])
        for (const [z, budget] of fallbacks) {
          for (const t of computeVisibleTiles(camera, z, this.baseRadius, budget)) {
            const k = this.tileKey(this.style, t.z, t.x, t.y)
            nextDesired.add(k)
            const entry = this.tiles.get(k)
            if (entry) entry.lastUsed = now
            else this.requestTile(this.style, t.z, t.x, t.y)
          }
        }

        const visible = computeVisibleTiles(camera, detailZ, this.baseRadius, detailBudget)
        for (const t of visible) {
          const k = this.tileKey(this.style, t.z, t.x, t.y)
          nextDesired.add(k)
          const entry = this.tiles.get(k)
          if (entry) entry.lastUsed = now
          else this.requestTile(this.style, t.z, t.x, t.y)
        }
      }

      this.desiredKeys = nextDesired
      for (const entry of this.tiles.values()) {
        entry.mesh.visible = entry.style === this.style && (entry.z === 2 || nextDesired.has(entry.key))
      }
    }

    for (const entry of this.tiles.values()) {
      if (!entry.mesh.visible) continue
      const cur = entry.mat.uniforms.uOpacity.value as number
      if (cur < 0.999) {
        const next = Math.min(1, (now - entry.loadedAt) / 160)
        entry.mat.uniforms.uOpacity.value = next
      }
    }
  }

  dispose() {
    this.disposed = true
    for (const imgs of this.loading.values()) {
      for (const img of imgs) {
        img.onload = null
        img.onerror = null
        img.src = ''
      }
    }
    this.loading.clear()
    for (const entry of this.tiles.values()) {
      this.group.remove(entry.mesh)
      entry.mesh.geometry.dispose()
      entry.mat.dispose()
      entry.tex.dispose()
    }
    for (const cap of [this.northCap, this.southCap]) {
      this.group.remove(cap.mesh)
      cap.mesh.geometry.dispose()
      cap.mat.dispose()
    }
    this.tiles.clear()
  }
}
