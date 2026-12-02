// A latency line on the globe: a continuous line of constant on-screen width
// (a thin bright core in a soft halo) with pulses of light travelling from the
// probe target to the node. The width is computed in screen space, so the line
// stays a crisp 2–3 px thread at any zoom instead of turning into a wide band
// or breaking up into scattered dots.
import * as THREE from 'three'

export type GlowLineOptions = {
  color: number
  /** Peak opacity of the line and its pulses */
  opacity: number
  /** Full width including the halo, in CSS pixels */
  width: number
  /** Distance between pulses, in world units (the globe's radius is 100) */
  spacing: number
  /** Pulse speed in world units per second; 0 for none */
  speed: number
  phase: number
  /** Dashed and without pulses: the probe is timing out */
  dashed: boolean
  pixelRatio: number
  /** Fade from faint at the start to full at the end (default); false for an even line */
  fade?: boolean
  /**
   * Pulses that keep about the same gap and speed on screen at any zoom (their spacing halves with
   * each doubling of zoom). They fade in from 2× to 8×, where the route particles get too sparse to read.
   * spacing: world units between pulses at 1×; rate: pulses passing a point per second.
   */
  flow?: { spacing: number; rate: number; gain: number }
}

const vertexShader = /* glsl */ `
  attribute vec3 aPrev;
  attribute vec3 aNext;
  attribute float aSide;
  attribute float aT;
  attribute float aDist;
  uniform vec2 uResolution;
  uniform float uWidth;
  uniform float uPixelRatio;
  varying float vSide;
  varying float vT;
  varying float vDist;

  vec2 toScreen(vec4 c) { return c.xy / c.w * 0.5 * uResolution; }

  void main() {
    mat4 mvp = projectionMatrix * modelViewMatrix;
    vec4 cur = mvp * vec4(position, 1.0);
    vec2 sc = toScreen(cur);
    vec2 a = sc - toScreen(mvp * vec4(aPrev, 1.0));
    vec2 b = toScreen(mvp * vec4(aNext, 1.0)) - sc;
    vec2 dir = dot(a, a) < 1e-6 ? b : (dot(b, b) < 1e-6 ? a : normalize(a) + normalize(b));
    dir = dot(dir, dir) < 1e-10 ? vec2(1.0, 0.0) : normalize(dir);
    vec2 normal = vec2(-dir.y, dir.x);
    cur.xy += normal * aSide * (0.5 * uWidth * uPixelRatio) / (0.5 * uResolution) * cur.w;
    gl_Position = cur;
    vSide = aSide;
    vT = aT;
    vDist = aDist;
  }
`

const fragmentShader = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  uniform float uTime;
  uniform float uPulses;
  uniform float uRate;
  uniform float uPhase;
  uniform float uDashed;
  uniform float uFade;
  uniform float uZoom;
  uniform float uFlowGain;
  uniform float uFlowSpacing;
  uniform float uFlowRate;
  varying float vSide;
  varying float vT;
  varying float vDist;

  void main() {
    float d = abs(vSide);
    float core = 1.0 - smoothstep(0.14, 0.3, d);
    float halo = exp(-d * d * 6.0) * (1.0 - smoothstep(0.7, 1.0, d));
    // Fainter where it leaves the probe target, full where it lands on the node (unless even)
    float body = uOpacity * mix(1.0, (0.35 + 0.65 * vT) * smoothstep(0.0, 0.03, vT), uFade);
    float pulse = 0.0;
    if (uDashed > 0.5) {
      body *= step(0.45, fract(vT * uPulses * 7.0));
    } else {
      // Sawtooth along the line: brightest at each pulse's head, fading behind it
      float ph = fract(vT * uPulses - uTime * uRate + uPhase);
      pulse = pow(ph, 9.0) * (1.0 - smoothstep(0.985, 1.0, ph));
      if (uFlowGain > 0.0) {
        float lvl = exp2(floor(log2(max(uZoom, 1.0))));
        float fp = fract(vDist * lvl / uFlowSpacing - uTime * uFlowRate + uPhase);
        float flow = pow(fp, 6.0) * (1.0 - smoothstep(0.96, 1.0, fp));
        pulse = max(pulse, flow * uFlowGain * smoothstep(2.0, 8.0, uZoom));
      }
    }
    float alpha = body * (core * 0.8 + halo * 0.28) + uOpacity * pulse * (core + halo * 0.9);
    vec3 col = mix(uColor, vec3(1.0), pulse * core * 0.6);
    if (alpha < 0.004) discard;
    gl_FragColor = vec4(col, min(alpha, 1.0));
  }
`

export function buildGlowLine(points: THREE.Vector3[], opts: GlowLineOptions): { mesh: THREE.Mesh; material: THREE.ShaderMaterial } {
  const n = points.length
  const pos = new Float32Array(n * 2 * 3)
  const prev = new Float32Array(n * 2 * 3)
  const next = new Float32Array(n * 2 * 3)
  const side = new Float32Array(n * 2)
  const tAttr = new Float32Array(n * 2)
  const dAttr = new Float32Array(n * 2)
  const cum = new Float32Array(n)
  for (let i = 1; i < n; i++) cum[i] = cum[i - 1] + points[i].distanceTo(points[i - 1])
  const len = cum[n - 1] || 1
  for (let i = 0; i < n; i++) {
    const p = points[i]
    const pp = points[Math.max(0, i - 1)]
    const pn = points[Math.min(n - 1, i + 1)]
    for (let s = 0; s < 2; s++) {
      const v = i * 2 + s
      pos.set([p.x, p.y, p.z], v * 3)
      prev.set([pp.x, pp.y, pp.z], v * 3)
      next.set([pn.x, pn.y, pn.z], v * 3)
      side[v] = s === 0 ? -1 : 1
      tAttr[v] = cum[i] / len
      dAttr[v] = cum[i]
    }
  }
  const index: number[] = []
  for (let i = 0; i < n - 1; i++) {
    const a = i * 2
    index.push(a, a + 1, a + 2, a + 1, a + 3, a + 2)
  }
  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3))
  geo.setAttribute('aPrev', new THREE.BufferAttribute(prev, 3))
  geo.setAttribute('aNext', new THREE.BufferAttribute(next, 3))
  geo.setAttribute('aSide', new THREE.BufferAttribute(side, 1))
  geo.setAttribute('aT', new THREE.BufferAttribute(tAttr, 1))
  geo.setAttribute('aDist', new THREE.BufferAttribute(dAttr, 1))
  geo.setIndex(index)

  // Whole pulses along the line, spaced about `spacing` apart; the rate keeps
  // them moving at `speed` world units per second whatever the line's length.
  const pulses = Math.max(1, Math.round(len / opts.spacing))
  const rate = opts.speed > 0 ? (opts.speed / len) * pulses : 0
  const material = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(opts.color) },
      uOpacity: { value: opts.opacity },
      uTime: { value: 0 },
      uPulses: { value: pulses },
      uRate: { value: rate },
      uPhase: { value: opts.phase },
      uDashed: { value: opts.dashed ? 1 : 0 },
      uFade: { value: opts.fade === false ? 0 : 1 },
      uZoom: { value: 1 },
      uFlowGain: { value: opts.flow?.gain ?? 0 },
      uFlowSpacing: { value: opts.flow?.spacing ?? 48 },
      uFlowRate: { value: opts.flow?.rate ?? 0 },
      uWidth: { value: opts.width },
      uPixelRatio: { value: opts.pixelRatio },
      uResolution: { value: new THREE.Vector2(1280, 760) },
    },
    vertexShader,
    fragmentShader,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    side: THREE.DoubleSide,
    blending: THREE.NormalBlending,
  })
  const mesh = new THREE.Mesh(geo, material)
  mesh.frustumCulled = false
  return { mesh, material }
}
