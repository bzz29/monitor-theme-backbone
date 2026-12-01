// China's carrier networks the visitor classifier (src/backbone/visitor-trace.ts)
// recognises, with the names the visitor route shows for them. Shared by the
// build of the Chinese carrier table (scripts/carrier-table.mjs) and by the
// lookup, which names these ASNs in Chinese whichever table found them.
//
// Order matters to the table build only: for a prefix two of these announce at
// the same length, the earlier keeps it, so premium and international networks
// come first.
export const CN_CARRIERS: ReadonlyArray<readonly [asn: number, name: string]> = [
  [4809, '中国电信 CN2'],
  [23764, '中国电信国际 CTG'],
  [9929, '中国联通 9929'],
  [10099, '中国联通国际'],
  [58453, '中国移动国际 CMI'],
  [4134, '中国电信'],
  [4812, '中国电信'],
  [4816, '中国电信'],
  [4837, '中国联通'],
  [17621, '中国联通'],
  [17622, '中国联通'],
  [17623, '中国联通'],
  [9808, '中国移动'],
  [24400, '中国移动'],
  ...[56040, 56041, 56042, 56044, 56046, 56047, 56048].map((asn) => [asn, '中国移动'] as const),
  [4538, '中国教育网'],
  [7497, '中国科技网'],
  [7641, '中国广电'],
  [139018, '中国广电'],
]

const NAMES = new Map(CN_CARRIERS)

/** The Chinese name for one of these networks, else undefined. */
export function cnCarrierName(asn: number): string | undefined {
  return NAMES.get(asn)
}
