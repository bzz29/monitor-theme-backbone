// Latency as a status class: good / fair / slow / poor, in the four status
// colours (green, yellow, orange, red) that are designed to sit together.
// They mark the globe and map lines, the radar nodes, the latency strips and
// the dots beside latency figures. The figure itself is always printed next to
// the colour, so the colour never carries the meaning alone; text stays in
// the neutral inks.
//
// The colours are the dataviz reference status palette (validated for both
// light and dark surfaces); latency is a state here, not a magnitude ramp.

export type LatencyTier = { max: number; label: string; name: string; css: string; hex: number; ink: string }

const DARK_INK = '#0b0b0b'
const LIGHT_INK = '#ffffff'

const tier = (max: number, label: string, name: string, css: string, ink: string): LatencyTier => ({
  max,
  label,
  name,
  css,
  hex: parseInt(css.slice(1), 16),
  ink,
})

export const LATENCY_TIERS: readonly LatencyTier[] = [
  tier(100, '<100', '良好', '#0ca30c', LIGHT_INK),
  tier(180, '100–180', '一般', '#fab219', DARK_INK),
  tier(260, '180–260', '较慢', '#ec835a', DARK_INK),
  tier(Infinity, '260+', '很慢', '#d03b3b', LIGHT_INK),
]

/** No reading: node offline, probe timed out, or no data yet. */
export const UNKNOWN_CSS = '#898781'
export const DOWN_CSS = UNKNOWN_CSS
/** Packet loss and outages in charts: the critical status colour. */
export const CRITICAL_CSS = '#d03b3b'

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
  return latencyTier(ms)?.ink ?? LIGHT_INK
}

export function latencyHex(ms: number | null | undefined, online = true): number {
  return parseInt(latencyCss(ms, online).slice(1), 16)
}

/** The classes as equal flat steps, for compact legends. */
export const LATENCY_GRADIENT = `linear-gradient(90deg, ${LATENCY_TIERS.map((t, i) => {
  const a = ((i / LATENCY_TIERS.length) * 100).toFixed(2)
  const b = (((i + 1) / LATENCY_TIERS.length) * 100).toFixed(2)
  return `${t.css} ${a}% ${b}%`
}).join(', ')})`
