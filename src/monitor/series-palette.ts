// Colours for chart series (one colour per probe line, per metric). This is the
// dataviz reference categorical palette in its validated order; the order is
// what keeps neighbouring series apart for colour-blind readers, so slots are
// assigned in order and never cycled past the end into look-alikes.
// 电信 / 联通 / 移动 always take the first three slots so a carrier keeps its
// colour from chart to chart.

export const SERIES = ['#3987e5', '#d95926', '#199e70', '#c98500', '#d55181', '#0ca30c', '#9085e9', '#e66767'] as const

/** A probe line's colour: the three carriers by name, others by position after them. */
export function probeSeriesColor(hint: string, idx: number): string {
  if (/电信|\bct\b|telecom/i.test(hint)) return SERIES[0]
  if (/联通|\bcu\b|unicom/i.test(hint)) return SERIES[1]
  if (/移动|\bcm\b|mobile/i.test(hint)) return SERIES[2]
  return SERIES[Math.min(SERIES.length - 1, 3 + (idx % (SERIES.length - 3)))]
}
