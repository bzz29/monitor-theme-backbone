import type { BackboneFiber, BackboneStation } from './backbone-model'
import type { ProbeReturnRoute } from '../types'

export type CarrierTierKind = 'iepl' | 'tri-premium' | 'cn2' | '9929' | 'cmin2' | 'jp-opt' | 'bgp'

export interface CarrierBadgeItem {
  code: 'CT' | 'CU' | 'CM' | 'IEPL'
  shortPrefix: string
  routeType: string
  label: string
  color: string
  premium: boolean
}

export interface CarrierProfile {
  kind: CarrierTierKind
  shortTag: string
  longTag: string
  /** 1..3 hex colors used for multi-strand 3D ribbons and spectrum pills */
  strandHexes: number[]
  cssAccent: string
  /** Full 3-carrier breakdown (电信 / 联通 / 移动) */
  carriers: CarrierBadgeItem[]
}

const COUNTRY_FLAGS: Record<string, string> = {
  CN: '🇨🇳',
  HK: '🇭🇰',
  TW: '🇹🇼',
  JP: '🇯🇵',
  SG: '🇸🇬',
  US: '🇺🇸',
  GB: '🇬🇧',
  DE: '🇩🇪',
  FR: '🇫🇷',
  NL: '🇳🇱',
  KR: '🇰🇷',
  AU: '🇦🇺',
}

export function countryFlag(countryCode?: string): string {
  if (!countryCode) return '🌐'
  return COUNTRY_FLAGS[countryCode.toUpperCase()] || '🌐'
}

const PREMIUM_ROUTE_RE = /CN2\s*GIA|CTGGIA|9929|10099|CUII|CMIN2|IEPL|IPLC/i

function normalizeRouteName(rt?: string): string {
  if (!rt) return ''
  const s = rt.trim()
  if (/^unknown$/i.test(s)) return ''
  if (/^10099$/i.test(s)) return '9929/10099'
  return s
}

function buildCarriersFromReturnRoutes(routes?: ProbeReturnRoute[]): CarrierBadgeItem[] {
  if (!routes || routes.length === 0) return []
  const byCarrier = new Map(routes.map((r) => [r.carrier, r]))
  const defs: Array<{ key: 'telecom' | 'unicom' | 'mobile'; code: 'CT' | 'CU' | 'CM'; prefix: string; color: string }> = [
    { key: 'telecom', code: 'CT', prefix: '电', color: '#38bdf8' },
    { key: 'unicom', code: 'CU', prefix: '联', color: '#a78bfa' },
    { key: 'mobile', code: 'CM', prefix: '移', color: '#e8c47a' },
  ]
  const out: CarrierBadgeItem[] = []
  for (const d of defs) {
    const raw = byCarrier.get(d.key)?.route_type
    const norm = normalizeRouteName(raw)
    if (!norm) continue
    const premium = PREMIUM_ROUTE_RE.test(norm)
    out.push({
      code: d.code,
      shortPrefix: d.prefix,
      routeType: norm,
      label: `${d.prefix} ${norm}`,
      color: /IEPL|IPLC/i.test(norm) ? '#34d399' : d.color,
      premium,
    })
  }
  return out
}

/** Classify any server or fiber into its exact China 3-ISP optimization profile, preferring real return_routes data. */
export function resolveCarrierProfile(
  textSource: string,
  category?: BackboneStation['category'],
  returnRoutes?: ProbeReturnRoute[],
): CarrierProfile {
  const t = textSource || ''
  const realCarriers = buildCarriersFromReturnRoutes(returnRoutes)
  const premiumCarriers = realCarriers.filter((c) => c.premium)

  // 1. IEPL / IPLC 专线 (real return_routes all IEPL OR generic name matches)
  const isIepl =
    (realCarriers.length > 0 && realCarriers.every((c) => /IEPL|IPLC/i.test(c.routeType))) ||
    /IEPL|IPLC|跨境专线|深港专线|沪日专线|港专/i.test(t)
  if (isIepl) {
    const carriers: CarrierBadgeItem[] =
      realCarriers.length > 0
        ? realCarriers
        : [
          { code: 'CT', shortPrefix: '电', routeType: 'IEPL', label: '电 IEPL', color: '#34d399', premium: true },
          { code: 'CU', shortPrefix: '联', routeType: 'IEPL', label: '联 IEPL', color: '#34d399', premium: true },
          { code: 'CM', shortPrefix: '移', routeType: 'IEPL', label: '移 IEPL', color: '#34d399', premium: true },
        ]
    return {
      kind: 'iepl',
      shortTag: '三网 IEPL',
      longTag: 'IEPL 跨境物理专线 · 三网低抖动直通',
      strandHexes: [0x34d399, 0x2dd4bf],
      cssAccent: '#34d399',
      carriers,
    }
  }

  // 2. Real 3-carrier return_routes where ALL 3 (or ≥ 2) carriers are premium optimized!
  if (premiumCarriers.length >= 2) {
    const uniqueTypes = [...new Set(realCarriers.map((c) => c.routeType))]
    const allSame = uniqueTypes.length === 1
    const shortTag = allSame
      ? `三网 ${uniqueTypes[0]}`
      : realCarriers.map((c) => c.routeType.replace('9929/10099', '9929')).filter((v, i, a) => a.indexOf(v) === i).join(' · ')
    const longTag = realCarriers.map((c) => c.label).join(' · ')
    return {
      kind: 'tri-premium',
      shortTag,
      longTag,
      strandHexes: [0x38bdf8, 0xa78bfa, 0xe8c47a],
      cssAccent: '#38bdf8',
      carriers: realCarriers,
    }
  }

  // 3. Fallback heuristic when return_routes is absent on a fiber/relay (purely generic line technology terms)
  const isTri = /三网优化|三网\s*9929|三网\s*CN2|三网\s*GIA|三网回程/i.test(t)
  if (isTri) {
    const isAll9929 = /三网\s*9929/i.test(t)
    const isAllGia = /三网\s*CN2|三网\s*GIA/i.test(t)
    const carriers: CarrierBadgeItem[] = isAll9929
      ? [
        { code: 'CT', shortPrefix: '电', routeType: '9929', label: '电 9929', color: '#38bdf8', premium: true },
        { code: 'CU', shortPrefix: '联', routeType: '9929/10099', label: '联 9929/10099', color: '#a78bfa', premium: true },
        { code: 'CM', shortPrefix: '移', routeType: '9929', label: '移 9929', color: '#e8c47a', premium: true },
      ]
      : isAllGia
        ? [
          { code: 'CT', shortPrefix: '电', routeType: 'CN2 GIA', label: '电 CN2 GIA', color: '#38bdf8', premium: true },
          { code: 'CU', shortPrefix: '联', routeType: 'CN2 GIA', label: '联 CN2 GIA', color: '#a78bfa', premium: true },
          { code: 'CM', shortPrefix: '移', routeType: 'CN2 GIA', label: '移 CN2 GIA', color: '#e8c47a', premium: true },
        ]
        : [
          { code: 'CT', shortPrefix: '电', routeType: 'CN2 GIA', label: '电 CN2 GIA', color: '#38bdf8', premium: true },
          { code: 'CU', shortPrefix: '联', routeType: '9929/10099', label: '联 9929/10099', color: '#a78bfa', premium: true },
          { code: 'CM', shortPrefix: '移', routeType: 'CMIN2', label: '移 CMIN2', color: '#e8c47a', premium: true },
        ]
    const shortTag = isAll9929 ? '三网 9929' : isAllGia ? '三网 CN2 GIA' : 'CN2 GIA · 9929 · CMIN2'
    return {
      kind: 'tri-premium',
      shortTag,
      longTag: carriers.map((c) => c.label).join(' · '),
      strandHexes: [0x38bdf8, 0xa78bfa, 0xe8c47a],
      cssAccent: '#38bdf8',
      carriers,
    }
  }

  // 4. Single-carrier premium or JP/HK direct
  if (/CN2\s*GIA|CTGGIA|CN2/i.test(t)) {
    return {
      kind: 'cn2',
      shortTag: 'CN2 GIA',
      longTag: realCarriers.length ? realCarriers.map((c) => c.label).join(' · ') : '电信 CN2 GIA 精品直连',
      strandHexes: [0x38bdf8, 0x7dd3fc],
      cssAccent: '#38bdf8',
      carriers: realCarriers.length ? realCarriers : [{ code: 'CT', shortPrefix: '电', routeType: 'CN2 GIA', label: '电 CN2 GIA', color: '#38bdf8', premium: true }],
    }
  }

  if (/9929|CUII/i.test(t)) {
    return {
      kind: '9929',
      shortTag: 'AS9929',
      longTag: realCarriers.length ? realCarriers.map((c) => c.label).join(' · ') : '联通 AS9929 精品回程',
      strandHexes: [0xa78bfa, 0xc4b5fd],
      cssAccent: '#a78bfa',
      carriers: realCarriers.length ? realCarriers : [{ code: 'CU', shortPrefix: '联', routeType: '9929', label: '联 9929', color: '#a78bfa', premium: true }],
    }
  }

  if (/CMIN2/i.test(t)) {
    return {
      kind: 'cmin2',
      shortTag: 'CMIN2',
      longTag: realCarriers.length ? realCarriers.map((c) => c.label).join(' · ') : '移动 CMIN2 精品优化',
      strandHexes: [0xe8c47a, 0xfde68a],
      cssAccent: '#e8c47a',
      carriers: realCarriers.length ? realCarriers : [{ code: 'CM', shortPrefix: '移', routeType: 'CMIN2', label: '移 CMIN2', color: '#e8c47a', premium: true }],
    }
  }

  if (/亚太优化|直连优化|\bCO\b|CMI\s*直连/i.test(t)) {
    return {
      kind: 'jp-opt',
      shortTag: '亚太优化',
      longTag: realCarriers.length ? realCarriers.map((c) => c.label).join(' · ') : '亚太精品直连互联',
      strandHexes: [0x22d3ee, 0x34d399],
      cssAccent: '#22d3ee',
      carriers: realCarriers,
    }
  }

  if (category === 'residential') {
    return {
      kind: 'bgp',
      shortTag: '原生家宽',
      longTag: realCarriers.length ? realCarriers.map((c) => c.label).join(' · ') : 'S+ 原生住宅宽带落地',
      strandHexes: [0x34d399],
      cssAccent: '#34d399',
      carriers: realCarriers,
    }
  }

  return {
    kind: 'bgp',
    shortTag: /4837/i.test(t) ? 'AS4837' : 'BGP 互联',
    longTag: realCarriers.length ? realCarriers.map((c) => c.label).join(' · ') : '标准 BGP 国际互联',
    strandHexes: [0x60a5fa],
    cssAccent: '#60a5fa',
    carriers: realCarriers,
  }
}

export function resolveStationCarrier(station: BackboneStation): CarrierProfile {
  return resolveCarrierProfile(
    `${station.name} ${station.returnRouteSummary || ''} ${station.providerName || ''}`,
    station.category,
    station.server?.return_routes,
  )
}

export function resolveFiberCarrier(
  fiber: BackboneFiber,
  from?: BackboneStation,
  to?: BackboneStation,
): CarrierProfile {
  const routes = from?.server?.return_routes?.length ? from.server.return_routes : to?.server?.return_routes
  return resolveCarrierProfile(
    `${fiber.label} ${fiber.chainNames.join(' ')} ${from?.name || ''} ${from?.returnRouteSummary || ''} ${to?.name || ''} ${to?.returnRouteSummary || ''}`,
    from?.category === 'relay' ? 'relay' : to?.category,
    routes,
  )
}
