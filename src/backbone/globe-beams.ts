import * as THREE from 'three'

/**
 * Build a flat Earth-hugging cartographic ribbon band along realistic seabed / terrestrial waypoints.
 * Uses true cumulative 3D arc-length for UVs so fault dashes and signal ticks move at uniform physical speed.
 */
export function buildSurfaceRibbonGeometry(
  surfacePoints: THREE.Vector3[],
  halfWidth: number,
  radiusOffset = 0.0,
  uniformWidth = true,
): THREE.BufferGeometry {
  const n = surfacePoints.length
  const last = Math.max(1, n - 1)
  const positions: number[] = []
  const uvs: number[] = []
  const indices: number[] = []

  const tangent = new THREE.Vector3()
  const up = new THREE.Vector3()
  const side = new THREE.Vector3()
  const leftPt = new THREE.Vector3()
  const rightPt = new THREE.Vector3()

  const cumLen = new Float64Array(n)
  for (let i = 1; i < n; i++) {
    cumLen[i] = cumLen[i - 1] + surfacePoints[i].distanceTo(surfacePoints[i - 1])
  }
  const totalLen = Math.max(1e-4, cumLen[last])

  for (let i = 0; i < n; i++) {
    const t = cumLen[i] / totalLen
    const pt = surfacePoints[i]
    const r = pt.length() + radiusOffset
    const prev = surfacePoints[Math.max(0, i - 1)]
    const next = surfacePoints[Math.min(last, i + 1)]
    tangent.subVectors(next, prev).normalize()
    up.copy(pt).normalize()
    side.crossVectors(tangent, up)
    if (side.lengthSq() < 1e-6) side.set(1, 0, 0)
    else side.normalize()

    const w = uniformWidth ? halfWidth : halfWidth * (0.35 + 0.65 * Math.pow(Math.sin(Math.PI * t), 0.5))
    leftPt.copy(pt).addScaledVector(side, -w).normalize().multiplyScalar(r)
    rightPt.copy(pt).addScaledVector(side, w).normalize().multiplyScalar(r)

    positions.push(leftPt.x, leftPt.y, leftPt.z, rightPt.x, rightPt.y, rightPt.z)
    uvs.push(t, 0, t, 1)
  }

  for (let i = 0; i < n - 1; i++) {
    const a = i * 2
    const b = a + 1
    const c = a + 2
    const d = a + 3
    indices.push(a, c, b, b, c, d)
  }

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2))
  geo.setIndex(indices)
  geo.computeVertexNormals()
  geo.computeBoundingSphere()
  return geo
}

export interface CartographicCableOpts {
  colorHex: number
  casingHex?: number
  opacity: number
  speed?: number
  phase?: number
  direction?: number
  signalStrength?: number
  dashed?: boolean
  /** How strongly the stroke thins as the camera zooms in (0 = fixed world width). Default 0.58 */
  zoomExponent?: number
}

/**
 * Authentic TeleGeography / GIS Cartographic Submarine & Terrestrial Cable Material:
 * - Pure NormalBlending (zero additive neon bloom)
 * - Crisp dark navy map casing outline + solid colored core
 * - Zoom-adaptive screen-consistent stroke width via uZoom uniform
 * - Optional subtle directional signal ticks confined strictly inside the cable core
 */
export function createCartographicCableMaterial(opts: CartographicCableOpts): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uColor: { value: new THREE.Color(opts.colorHex) },
      uCasing: { value: new THREE.Color(opts.casingHex ?? 0x040914) },
      uOpacity: { value: opts.opacity },
      uSpeed: { value: opts.speed ?? 0.0 },
      uPhase: { value: opts.phase ?? 0.0 },
      uDir: { value: opts.direction ?? 1.0 },
      uSignal: { value: opts.signalStrength ?? 0.0 },
      uDashed: { value: opts.dashed ? 1.0 : 0.0 },
      uZoom: { value: 1.0 },
      uZoomExp: { value: opts.zoomExponent ?? 0.58 },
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
      uniform vec3 uColor;
      uniform vec3 uCasing;
      uniform float uOpacity;
      uniform float uSpeed;
      uniform float uPhase;
      uniform float uDir;
      uniform float uSignal;
      uniform float uDashed;
      uniform float uZoom;
      uniform float uZoomExp;
      varying vec2 vUv;
      void main() {
        float t = vUv.x;
        // Scale cartographic stroke inversely with camera zoom so cables stay crisp ~3-5px vector ink from 1x global to 12x street zoom
        float zoomTighten = clamp(pow(max(1.0, uZoom), uZoomExp), 1.0, 4.8);
        float across = abs(vUv.y - 0.5) * 2.0 * zoomTighten;

        float outerMask = 1.0 - smoothstep(0.86, 1.0, across);
        float coreMask = 1.0 - smoothstep(0.62, 0.78, across);
        if (outerMask < 0.01) discard;

        if (uDashed > 0.5) {
          float dash = step(0.42, fract(t * 42.0 - uTime * 0.4));
          if (dash < 0.5) discard;
        }

        float tick = 0.0;
        if (uSignal > 0.01) {
          float flow = fract(t * 14.0 - uTime * uSpeed * 4.5 * uDir + uPhase * 5.0);
          tick = smoothstep(0.08, 0.14, flow) * smoothstep(0.32, 0.24, flow) * uSignal;
        }

        vec3 coreCol = mix(uColor, vec3(0.95, 0.99, 1.0), clamp(tick * 0.55, 0.0, 0.58));
        vec3 col = mix(uCasing, coreCol, coreMask);
        float alpha = mix(uOpacity * 0.82, uOpacity, coreMask) * outerMask;
        gl_FragColor = vec4(col, clamp(alpha, 0.0, 0.98));
      }
    `,
    transparent: true,
    side: THREE.DoubleSide,
    blending: THREE.NormalBlending,
    depthWrite: false,
  })
}
