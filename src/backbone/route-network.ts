import { geoInterpolate } from 'd3-geo'

/**
 * Trunk bundling for fleet routes.
 *
 * Routes that physically share the same subsea system pass through the same waypoints
 * (e.g. every East Asia → US route crosses the Pacific through identical ocean waypoints).
 * Instead of drawing N nearly-overlapping curves, we decompose all routes into a waypoint
 * graph, merge identical segments into one edge, and record how many routes each edge carries.
 * The renderer then draws each edge once with width ∝ √(routes carried): thin feeders branch
 * off to each city, while the shared ocean crossing becomes a single trunk.
 */

export type LonLat = [number, number]

export interface NetworkRouteInput {
  id: string
  waypoints: LonLat[]
}

export interface NetworkEdge {
  key: string
  /** Canonical endpoint keys (a < b) */
  a: string
  b: string
  aCoord: LonLat
  bCoord: LonLat
  /** Dominant neighbours (for C1-smooth Catmull-Rom through the edge); null = free end */
  prevCoord: LonLat | null
  nextCoord: LonLat | null
  routeIds: string[]
}

export interface NetworkNode {
  key: string
  coord: LonLat
  edgeKeys: Set<string>
  routeIds: Set<string>
}

export interface RouteNetwork {
  edges: NetworkEdge[]
  edgeMap: Map<string, NetworkEdge>
  nodes: Map<string, NetworkNode>
}

export function nodeKey(p: LonLat): string {
  return `${p[0].toFixed(2)},${p[1].toFixed(2)}`
}

function edgeKeyOf(ka: string, kb: string): string {
  return ka < kb ? `${ka}|${kb}` : `${kb}|${ka}`
}

function pickDominant(counts: Map<string, { coord: LonLat; n: number }>): LonLat | null {
  let best: { coord: LonLat; n: number } | null = null
  for (const v of counts.values()) {
    if (!best || v.n > best.n) best = v
  }
  return best ? best.coord : null
}

/** Remove consecutive duplicate waypoints (identical node keys). */
function dedupeWaypoints(wps: LonLat[]): LonLat[] {
  const out: LonLat[] = []
  for (const p of wps) {
    if (out.length === 0 || nodeKey(out[out.length - 1]) !== nodeKey(p)) out.push(p)
  }
  return out
}

export function buildRouteNetwork(routes: NetworkRouteInput[]): RouteNetwork {
  const nodes = new Map<string, NetworkNode>()
  const acc = new Map<
    string,
    {
      a: string
      b: string
      aCoord: LonLat
      bCoord: LonLat
      prev: Map<string, { coord: LonLat; n: number }>
      next: Map<string, { coord: LonLat; n: number }>
      routeIds: Set<string>
    }
  >()

  const touchNode = (p: LonLat, routeId: string, edgeKey?: string) => {
    const k = nodeKey(p)
    let n = nodes.get(k)
    if (!n) {
      n = { key: k, coord: p, edgeKeys: new Set(), routeIds: new Set() }
      nodes.set(k, n)
    }
    n.routeIds.add(routeId)
    if (edgeKey) n.edgeKeys.add(edgeKey)
  }

  const bump = (m: Map<string, { coord: LonLat; n: number }>, p: LonLat | undefined) => {
    if (!p) return
    const k = nodeKey(p)
    const cur = m.get(k)
    if (cur) cur.n += 1
    else m.set(k, { coord: p, n: 1 })
  }

  for (const route of routes) {
    const wps = dedupeWaypoints(route.waypoints)
    if (wps.length < 2) continue
    for (let i = 0; i < wps.length - 1; i++) {
      let p1 = wps[i]
      let p2 = wps[i + 1]
      let p0: LonLat | undefined = wps[i - 1]
      let p3: LonLat | undefined = wps[i + 2]
      let k1 = nodeKey(p1)
      let k2 = nodeKey(p2)
      // Canonical orientation a < b so the same physical segment always merges
      if (k1 > k2) {
        ;[p1, p2] = [p2, p1]
        ;[k1, k2] = [k2, k1]
        ;[p0, p3] = [p3, p0]
      }
      const ek = edgeKeyOf(k1, k2)
      let e = acc.get(ek)
      if (!e) {
        e = { a: k1, b: k2, aCoord: p1, bCoord: p2, prev: new Map(), next: new Map(), routeIds: new Set() }
        acc.set(ek, e)
      }
      e.routeIds.add(route.id)
      bump(e.prev, p0)
      bump(e.next, p3)
      touchNode(p1, route.id, ek)
      touchNode(p2, route.id, ek)
    }
  }

  const edges: NetworkEdge[] = []
  const edgeMap = new Map<string, NetworkEdge>()
  for (const [key, e] of acc) {
    const edge: NetworkEdge = {
      key,
      a: e.a,
      b: e.b,
      aCoord: e.aCoord,
      bCoord: e.bCoord,
      prevCoord: pickDominant(e.prev),
      nextCoord: pickDominant(e.next),
      routeIds: [...e.routeIds].sort(),
    }
    edges.push(edge)
    edgeMap.set(key, edge)
  }
  // Wider (more shared) edges first so thin feeders render on top of trunks
  edges.sort((x, y) => y.routeIds.length - x.routeIds.length || x.key.localeCompare(y.key))
  return { edges, edgeMap, nodes }
}

function unwrapNear(lon: number, ref: number): number {
  let l = lon
  while (l - ref > 180) l -= 360
  while (l - ref < -180) l += 360
  return l
}

function wrapLon(lon: number): number {
  return ((((lon + 180) % 360) + 360) % 360) - 180
}

/**
 * Sample one network edge a → b as a smooth curve. Uses Catmull-Rom with the dominant
 * neighbours so consecutive trunk edges join with continuous tangents; free ends fall back to
 * reflected control points, and an isolated two-point edge is sampled as a true great circle.
 */
export function sampleNetworkEdge(edge: NetworkEdge, degPerStep = 1.1): LonLat[] {
  const p1 = edge.aCoord
  const p2: LonLat = [unwrapNear(edge.bCoord[0], p1[0]), edge.bCoord[1]]
  const spanDeg = Math.hypot(p2[0] - p1[0], p2[1] - p1[1])
  const steps = Math.max(6, Math.ceil(spanDeg / degPerStep))

  if (!edge.prevCoord && !edge.nextCoord) {
    const interp = geoInterpolate(edge.aCoord, edge.bCoord)
    const out: LonLat[] = []
    for (let s = 0; s <= steps; s++) out.push(interp(s / steps) as LonLat)
    return out
  }

  const p0: LonLat = edge.prevCoord
    ? [unwrapNear(edge.prevCoord[0], p1[0]), edge.prevCoord[1]]
    : [2 * p1[0] - p2[0], 2 * p1[1] - p2[1]]
  const p3: LonLat = edge.nextCoord
    ? [unwrapNear(edge.nextCoord[0], p2[0]), edge.nextCoord[1]]
    : [2 * p2[0] - p1[0], 2 * p2[1] - p1[1]]

  const out: LonLat[] = []
  for (let s = 0; s <= steps; s++) {
    const t = s / steps
    const t2 = t * t
    const t3 = t2 * t
    const lon =
      0.5 *
      (2 * p1[0] +
        (-p0[0] + p2[0]) * t +
        (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 +
        (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3)
    const lat =
      0.5 *
      (2 * p1[1] +
        (-p0[1] + p2[1]) * t +
        (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
        (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3)
    out.push([wrapLon(lon), Math.max(-85, Math.min(85, lat))])
  }
  return out
}

/**
 * Re-compose one route's polyline from the shared network edge samples, so a highlighted
 * route overlays the bundled trunk pixel-perfectly instead of drifting beside it.
 */
export function composeRoutePath(
  network: RouteNetwork,
  waypoints: LonLat[],
  sampleCache: Map<string, LonLat[]>,
): LonLat[] {
  const wps = dedupeWaypoints(waypoints)
  const out: LonLat[] = []
  for (let i = 0; i < wps.length - 1; i++) {
    const ka = nodeKey(wps[i])
    const kb = nodeKey(wps[i + 1])
    const edge = network.edgeMap.get(edgeKeyOf(ka, kb))
    if (!edge) continue
    let samples = sampleCache.get(edge.key)
    if (!samples) {
      samples = sampleNetworkEdge(edge)
      sampleCache.set(edge.key, samples)
    }
    const oriented = edge.a === ka ? samples : [...samples].reverse()
    out.push(...(out.length > 0 ? oriented.slice(1) : oriented))
  }
  return out
}
