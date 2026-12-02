import * as THREE from 'three'

/**
 * The material of a latency beam on the globe (one node → one probe target).
 *
 * A ribbon with a bright core and a soft halo, its colour running from a pale
 * tint at the probe's city to the latency colour at the node, and comets of
 * light travelling along it towards the node. Faster links move faster; busier
 * nodes carry more comets. A faint dark edge keeps the colour readable over the
 * bright satellite imagery. `uTime` and `uZoom` are driven by the globe's
 * animation loop like its other shader materials.
 */
export interface ProbeBeamOpts {
  colorHex: number
  opacity: number
  /** Comet speed, in beam lengths per second. */
  speed: number
  /** Comets on the beam at once, 1–3. */
  comets: number
  phase: number
  dashed?: boolean
}

export function createProbeBeamMaterial(opts: ProbeBeamOpts): THREE.ShaderMaterial {
  const tint = new THREE.Color(opts.colorHex).lerp(new THREE.Color(0xffffff), 0.3)
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uZoom: { value: 1 },
      uColor: { value: new THREE.Color(opts.colorHex) },
      uTint: { value: tint },
      uOpacity: { value: opts.opacity },
      uSpeed: { value: opts.speed },
      uComets: { value: Math.max(1, Math.min(3, Math.round(opts.comets))) },
      uPhase: { value: opts.phase },
      uDashed: { value: opts.dashed ? 1 : 0 },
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
      uniform float uZoom;
      uniform vec3 uColor;
      uniform vec3 uTint;
      uniform float uOpacity;
      uniform float uSpeed;
      uniform float uComets;
      uniform float uPhase;
      uniform float uDashed;
      varying vec2 vUv;
      void main() {
        float t = vUv.x;
        // Keep the stroke a similar width on screen as the camera zooms in
        float tighten = clamp(pow(max(1.0, uZoom), 0.55), 1.0, 4.0);
        float across = abs(vUv.y - 0.5) * 2.0 * tighten;
        if (across > 1.0) discard;
        if (uDashed > 0.5 && fract(t * 36.0) > 0.55) discard;

        float core = 1.0 - smoothstep(0.18, 0.42, across);
        float halo = pow(1.0 - across, 2.0);
        // Fade in and out at both ends so beams meet the ground softly
        float ends = smoothstep(0.0, 0.05, t) * smoothstep(1.0, 0.94, t);
        vec3 col = mix(uTint, uColor, smoothstep(0.0, 0.6, t));

        // Comets: a bright head with a tail behind it, travelling from the probe to the node
        float comet = 0.0;
        if (uDashed < 0.5) {
          float k = uComets;
          float d = fract((uTime * uSpeed + uPhase) * k - t * k);
          comet = exp(-d * 9.0);
        }
        // A thin dark edge keeps the colour legible over bright terrain
        vec3 edge = col * 0.18;
        vec3 outCol = mix(edge, col, core);
        outCol = mix(outCol, vec3(1.0), comet * core * 0.55);
        float alpha = (core * 0.78 + (1.0 - core) * halo * 0.38 + comet * 0.35) * uOpacity;
        gl_FragColor = vec4(outCol, clamp(alpha * ends, 0.0, 1.0));
      }
    `,
    transparent: true,
    side: THREE.DoubleSide,
    blending: THREE.NormalBlending,
    depthWrite: false,
  })
}
