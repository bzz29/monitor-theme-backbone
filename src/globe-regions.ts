import { countryCodeToFlag, FLAG_OPTIONS } from './country-flag.ts'
export type PremiumProbeRegion = {
  code: string
  label: string
  total: number
  online: number
}

const names = new Map(FLAG_OPTIONS.map(({ code, label }) => [code, label]))

/** 地区分组标题：主控的地区可能是旗帜、国家代码或「HK · 香港」这类写法，统一成「旗帜 中文名」；认不出时原样显示 */
export function regionGroupLabel(region: string): string {
  const code = globeCountryCode(region)
  return code ? `${countryCodeToFlag(code)} ${names.get(code) || code}` : region
}

export function globeCountryCode(region: string): string {
  const raw = region.trim()
  const points = [...raw].map(char => char.codePointAt(0) || 0)
  if (points.length === 2 && points.every(point => point >= 0x1f1e6 && point <= 0x1f1ff)) {
    return points.map(point => String.fromCharCode(point - 0x1f1e6 + 65)).join('')
  }
  const code = raw.split(/[·,\s]+/)[0]?.toUpperCase() || ''
  return /^[A-Z]{2}$/.test(code) ? code : ''
}

export function buildGlobeRegions(regions: string[]): PremiumProbeRegion[] {
  const counts = new Map<string, number>()
  for (const region of regions) {
    const code = globeCountryCode(region)
    if (code) counts.set(code, (counts.get(code) || 0) + 1)
  }
  return [...counts].sort(([a], [b]) => a.localeCompare(b)).map(([code, total]) => ({
    code,
    label: `${countryCodeToFlag(code)} ${names.get(code) || code}`,
    total,
    // String-only callers provide region counts, not online status.
    online: 0,
  }))
}
