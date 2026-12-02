// One latency colour scale for the whole theme: globe and map lines, radar
// nodes, node cards, the node list and the latency strips. monitor measures
// each node's round trip to the probe targets the operator set up; the colour
// says that figure. Flat, saturated steps from green (fast) to vermilion
// (slow), each with the ink that reads on top of it.

export type LatencyTier = { max: number; label: string; css: string; hex: number; ink: string }

const DARK_INK = '#111114'
const LIGHT_INK = '#ffffff'

const tier = (max: number, label: string, css: string, ink: string): LatencyTier => ({
  max,
  label,
  css,
  hex: parseInt(css.slice(1), 16),
  ink,
})

export const LATENCY_TIERS: readonly LatencyTier[] = [
  tier(50, '<50', '#22d37e', DARK_INK),
  tier(100, '50–100', '#19c2f2', DARK_INK),
  tier(150, '100–150', '#3d63ff', LIGHT_INK),
  tier(200, '150–200', '#9b5cff', LIGHT_INK),
  tier(260, '200–260', '#ffb020', DARK_INK),
  tier(Infinity, '260+', '#ff5a1f', DARK_INK),
]

/** No current reading (node online but its probes have no data yet). */
export const UNKNOWN_CSS = '#8e8e99'
/** Node offline, or every probe timed out. */
export const DOWN_CSS = '#ff2d6f'

export function latencyTier(ms: number | null | undefined): LatencyTier | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms <= 0) return null
  return LATENCY_TIERS.find((t) => ms < t.max) ?? LATENCY_TIERS[LATENCY_TIERS.length - 1]
}

export function latencyCss(ms: number | null | undefined, online = true): string {
  if (!online) return DOWN_CSS
  return latencyTier(ms)?.css ?? UNKNOWN_CSS
}

/** Text colour that reads on a latencyCss fill. */
export function latencyInk(ms: number | null | undefined, online = true): string {
  if (!online) return LIGHT_INK
  return latencyTier(ms)?.ink ?? DARK_INK
}

export function latencyHex(ms: number | null | undefined, online = true): number {
  return parseInt(latencyCss(ms, online).slice(1), 16)
}

/** The scale as flat, equal steps (no blending between them), for legends. */
export const LATENCY_GRADIENT = `linear-gradient(90deg, ${LATENCY_TIERS.map((t, i) => {
  const a = ((i / LATENCY_TIERS.length) * 100).toFixed(2)
  const b = (((i + 1) / LATENCY_TIERS.length) * 100).toFixed(2)
  return `${t.css} ${a}% ${b}%`
}).join(', ')})`
