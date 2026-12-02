// One latency colour scale for the whole theme: globe and map links, radar
// nodes, node cards and the latency strips. monitor measures each node's round
// trip to the probe targets the operator set up; this is the one figure every
// line on the globe is drawn from, so the colour says that figure and nothing
// guessed. Cool to warm as latency rises.

export type LatencyTier = { max: number; label: string; css: string; hex: number }

const tier = (max: number, label: string, css: string): LatencyTier => ({ max, label, css, hex: parseInt(css.slice(1), 16) })

export const LATENCY_TIERS: readonly LatencyTier[] = [
  tier(50, '<50', '#2dd4bf'),
  tier(100, '50–100', '#38bdf8'),
  tier(150, '100–150', '#818cf8'),
  tier(200, '150–200', '#c084fc'),
  tier(260, '200–260', '#f6b74d'),
  tier(Infinity, '260+', '#fb7185'),
]

/** No current reading (node online but its probes have no data yet). */
export const UNKNOWN_CSS = '#94a3b8'
/** Node offline, or every probe timed out. */
export const DOWN_CSS = '#f43f5e'

export function latencyTier(ms: number | null | undefined): LatencyTier | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return null
  return LATENCY_TIERS.find((t) => ms < t.max) ?? LATENCY_TIERS[LATENCY_TIERS.length - 1]
}

export function latencyCss(ms: number | null | undefined, online = true): string {
  if (!online) return DOWN_CSS
  return latencyTier(ms)?.css ?? UNKNOWN_CSS
}

export function latencyHex(ms: number | null | undefined, online = true): number {
  return parseInt(latencyCss(ms, online).slice(1), 16)
}

/** CSS gradient through the scale, for legends. */
export const LATENCY_GRADIENT = `linear-gradient(90deg, ${LATENCY_TIERS.map((t) => t.css).join(', ')})`
