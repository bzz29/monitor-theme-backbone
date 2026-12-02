// The colour of one of the original project's route lines in the monitor theme:
// the measured latency of the nodes it connects, on the same scale as the
// legend, the node list and the cards. The route's course itself is the
// original's geographic sketch; only the colour is a measurement.
import type { BackboneStation } from '../backbone/backbone-model'
import { latencyCss } from './latency-palette.ts'

/**
 * The slowest online real node on the route decides the colour; red when every
 * real node on it is offline; slate when none has reported latency yet.
 */
export function routeLatencyCss(stations: Array<BackboneStation | undefined>, fallbackMs?: number): string {
  const real = stations.filter((s): s is BackboneStation => !!s && !s.virtual)
  const online = real.length === 0 || real.some((s) => s.online)
  const ms = real.filter((s) => s.online && (s.pingMs ?? 0) > 0).map((s) => s.pingMs as number)
  return latencyCss(ms.length ? Math.max(...ms) : fallbackMs, online)
}

export function routeLatencyHex(stations: Array<BackboneStation | undefined>, fallbackMs?: number): number {
  return parseInt(routeLatencyCss(stations, fallbackMs).slice(1), 16)
}
