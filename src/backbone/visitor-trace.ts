import type { ForwardChainData } from '../types.ts'
import type { BackboneGraph, BackboneStation } from './backbone-model.ts'
import { countryFlag, resolveStationCarrier } from './carrier-tier.ts'

export interface LiveVisitorTelemetry {
  ip: string
  city?: string
  region?: string
  country?: string
  continent?: string
  isp?: string
  asn?: number
  lat?: number
  lon?: number
  colo?: string
  tcp_rtt_ms?: number
  http_protocol?: string
  tls_version?: string
  timezone?: string
  detected_at?: string
  /** Client-measured HTTP round-trip time to /api/visitor in ms */
  http_rtt_ms?: number
  /** 'cf-worker' in production, 'local-preview' on local dev preview */
  source?: string
}

export interface DirectOriginProbe {
  status: 'ok' | 'unavailable' | 'disabled'
  ip?: string
  country?: string
  region?: string
  city?: string
  isp?: string
  label?: string
  coords?: [number, number]
  rttMs?: number
}

export interface VisitorNetworkClass {
  carrierKey: 'CT' | 'CU' | 'CM' | 'OTHER'
  carrierName: string
  backboneLabel: string
  colorHex: number
  colorCss: string
  isChinaMainland: boolean
}

export interface VisitorTraceHop {
  id: string
  label: string
  sub?: string
  coords: [number, number]
  role: 'direct-origin' | 'entry' | 'mid' | 'exit' | 'cf-edge'
  stationId?: string
  isIepl?: boolean
  ms?: number
}

export interface CarrierFleetHint {
  destLabel: string
  flag: string
  stationName: string
  stationId: string
  routeTag: string
  estMs: number | null
  isIepl: boolean
}

export interface VisitorRouteAnalysis {
  kind: 'fleet-chain' | 'fleet-node' | 'china-direct' | 'proxy-external'
  confidence: 'exact' | 'region' | 'none'
  isSplitTunnel: boolean
  headline: string
  subline: string
  matchReason?: string
  network: VisitorNetworkClass
  visitorCoords: [number, number] | null
  coloInfo: { code: string; name: string; coords: [number, number] } | null
  matchedStation: BackboneStation | null
  matchedChain: ForwardChainData | null
  hops: VisitorTraceHop[]
  carrierHints: CarrierFleetHint[]
}

/** Real Cloudflare Edge PoP (IATA code -> [lon, lat], Chinese display name) */
export const CF_COLO_ATLAS: Record<string, { name: string; coords: [number, number] }> = {
  HKG: { name: '香港赤鱲角', coords: [113.91, 22.31] },
  MFM: { name: '澳门', coords: [113.59, 22.15] },
  TPE: { name: '台北桃园', coords: [121.23, 25.08] },
  KHH: { name: '高雄', coords: [120.35, 22.58] },
  NRT: { name: '东京成田', coords: [140.39, 35.77] },
  HND: { name: '东京羽田', coords: [139.78, 35.55] },
  KIX: { name: '大阪关西', coords: [135.24, 34.43] },
  FUK: { name: '福冈', coords: [130.45, 33.59] },
  ICN: { name: '首尔仁川', coords: [126.44, 37.46] },
  SIN: { name: '新加坡樟宜', coords: [103.99, 1.36] },
  KUL: { name: '吉隆坡', coords: [101.71, 2.75] },
  BKK: { name: '曼谷', coords: [100.75, 13.69] },
  SGN: { name: '胡志明市', coords: [106.65, 10.82] },
  HAN: { name: '河内', coords: [105.81, 21.22] },
  MNL: { name: '马尼拉', coords: [121.02, 14.51] },
  CGK: { name: '雅加达', coords: [106.66, -6.13] },
  LAX: { name: '洛杉矶', coords: [-118.41, 33.94] },
  SJC: { name: '圣何塞', coords: [-121.93, 37.36] },
  SFO: { name: '旧金山', coords: [-122.38, 37.62] },
  SEA: { name: '西雅图', coords: [-122.31, 47.45] },
  PDX: { name: '波特兰', coords: [-122.60, 45.59] },
  LAS: { name: '拉斯维加斯', coords: [-115.15, 36.08] },
  PHX: { name: '凤凰城', coords: [-112.01, 33.43] },
  DFW: { name: '达拉斯', coords: [-97.04, 32.90] },
  IAH: { name: '休斯顿', coords: [-95.34, 29.99] },
  DEN: { name: '丹佛', coords: [-104.67, 39.86] },
  ORD: { name: '芝加哥', coords: [-87.90, 41.98] },
  IAD: { name: '华盛顿杜勒斯', coords: [-77.46, 38.95] },
  EWR: { name: '纽瓦克', coords: [-74.17, 40.69] },
  JFK: { name: '纽约', coords: [-73.78, 40.64] },
  BOS: { name: '波士顿', coords: [-71.01, 42.36] },
  ATL: { name: '亚特兰大', coords: [-84.43, 33.64] },
  MIA: { name: '迈阿密', coords: [-80.29, 25.80] },
  YVR: { name: '温哥华', coords: [-123.18, 49.19] },
  YYZ: { name: '多伦多', coords: [-79.63, 43.68] },
  LHR: { name: '伦敦希思罗', coords: [-0.45, 51.47] },
  MAN: { name: '曼彻斯特', coords: [-2.27, 53.35] },
  DUB: { name: '都柏林', coords: [-6.27, 53.42] },
  FRA: { name: '法兰克福', coords: [8.57, 50.03] },
  DUS: { name: '杜塞尔多夫', coords: [6.77, 51.29] },
  MUC: { name: '慕尼黑', coords: [11.79, 48.35] },
  BER: { name: '柏林', coords: [13.50, 52.37] },
  AMS: { name: '阿姆斯特丹', coords: [4.76, 52.31] },
  BRU: { name: '布鲁塞尔', coords: [4.48, 50.90] },
  LUX: { name: '卢森堡', coords: [6.21, 49.62] },
  CDG: { name: '巴黎', coords: [2.55, 49.01] },
  MRS: { name: '马赛', coords: [5.22, 43.44] },
  ZRH: { name: '苏黎世', coords: [8.55, 47.46] },
  MAD: { name: '马德里', coords: [-3.57, 40.47] },
  BCN: { name: '巴塞罗那', coords: [2.08, 41.30] },
  LIS: { name: '里斯本', coords: [-9.14, 38.77] },
  MXP: { name: '米兰', coords: [8.72, 45.63] },
  FCO: { name: '罗马', coords: [12.25, 41.80] },
  VIE: { name: '维也纳', coords: [16.57, 48.11] },
  PRG: { name: '布拉格', coords: [14.26, 50.10] },
  CPH: { name: '哥本哈根', coords: [12.66, 55.62] },
  OSL: { name: '奥斯陆', coords: [11.10, 60.19] },
  ARN: { name: '斯德哥尔摩', coords: [17.92, 59.65] },
  HEL: { name: '赫尔辛基', coords: [24.96, 60.32] },
  WAW: { name: '华沙', coords: [20.97, 52.17] },
  BUD: { name: '布达佩斯', coords: [19.26, 47.44] },
  OTP: { name: '布加勒斯特', coords: [26.09, 44.57] },
  SOF: { name: '索非亚', coords: [23.41, 42.70] },
  ATH: { name: '雅典', coords: [23.94, 37.94] },
  IST: { name: '伊斯坦布尔', coords: [28.75, 41.28] },
  YUL: { name: '蒙特利尔', coords: [-73.74, 45.47] },
  MEX: { name: '墨西哥城', coords: [-99.07, 19.44] },
  GRU: { name: '圣保罗', coords: [-46.47, -23.43] },
  GIG: { name: '里约热内卢', coords: [-43.25, -22.81] },
  FOR: { name: '福塔莱萨', coords: [-38.53, -3.78] },
  SCL: { name: '圣地亚哥', coords: [-70.79, -33.39] },
  EZE: { name: '布宜诺斯艾利斯', coords: [-58.54, -34.82] },
  BOG: { name: '波哥大', coords: [-74.15, 4.70] },
  LIM: { name: '利马', coords: [-77.11, -12.02] },
  SYD: { name: '悉尼', coords: [151.18, -33.95] },
  MEL: { name: '墨尔本', coords: [144.84, -37.67] },
  BNE: { name: '布里斯班', coords: [153.12, -27.38] },
  PER: { name: '珀斯', coords: [115.97, -31.94] },
  AKL: { name: '奥克兰', coords: [174.79, -37.01] },
  BOM: { name: '孟买', coords: [72.87, 19.09] },
  DEL: { name: '新德里', coords: [77.10, 28.56] },
  BLR: { name: '班加罗尔', coords: [77.71, 13.20] },
  MAA: { name: '钦奈', coords: [80.18, 12.99] },
  DXB: { name: '迪拜', coords: [55.36, 25.25] },
  BAH: { name: '巴林', coords: [50.63, 26.27] },
  RUH: { name: '利雅得', coords: [46.70, 24.96] },
  TLV: { name: '特拉维夫', coords: [34.89, 32.01] },
  CAI: { name: '开罗', coords: [31.41, 30.12] },
  JNB: { name: '约翰内斯堡', coords: [28.25, -26.14] },
  CPT: { name: '开普敦', coords: [18.60, -33.97] },
  LOS: { name: '拉各斯', coords: [3.32, 6.58] },
  NBO: { name: '内罗毕', coords: [36.93, -1.32] },
  // China Mainland JD/CF edge colos
  PVG: { name: '上海浦东', coords: [121.80, 31.14] },
  SHA: { name: '上海虹桥', coords: [121.34, 31.20] },
  PEK: { name: '北京首都', coords: [116.58, 40.08] },
  CAN: { name: '广州白云', coords: [113.30, 23.39] },
  SZX: { name: '深圳宝安', coords: [113.81, 22.64] },
  CTU: { name: '成都双流', coords: [103.95, 30.58] },
  WUH: { name: '武汉天河', coords: [114.21, 30.78] },
  HGH: { name: '杭州萧山', coords: [120.43, 30.23] },
  NKG: { name: '南京禄口', coords: [118.86, 31.74] },
  XIY: { name: '西安咸阳', coords: [108.75, 34.45] },
  CKG: { name: '重庆江北', coords: [106.64, 29.72] },
  TSN: { name: '天津滨海', coords: [117.35, 39.12] },
  TAO: { name: '青岛', coords: [120.37, 36.27] },
  FOC: { name: '福州', coords: [119.66, 25.93] },
  XMN: { name: '厦门', coords: [118.13, 24.54] },
  CGO: { name: '郑州', coords: [113.84, 34.52] },
  CSX: { name: '长沙', coords: [113.22, 28.19] },
  DLC: { name: '大连', coords: [121.54, 38.97] },
  SHE: { name: '沈阳', coords: [123.48, 41.64] },
}

/** Chinese city / province coordinate dictionary for domestic IP location resolution */
const CHINA_PLACE_COORDS: Array<[string, [number, number]]> = [
  ['北京', [116.41, 39.90]],
  ['上海', [121.47, 31.23]],
  ['深圳', [114.06, 22.54]],
  ['广州', [113.26, 23.13]],
  ['香港', [114.17, 22.32]],
  ['澳门', [113.54, 22.19]],
  ['台北', [121.56, 25.03]],
  ['新北', [121.46, 25.01]],
  ['台湾', [121.56, 25.03]],
  ['杭州', [120.15, 30.27]],
  ['南京', [118.80, 32.06]],
  ['苏州', [120.59, 31.30]],
  ['成都', [104.07, 30.66]],
  ['重庆', [106.55, 29.56]],
  ['武汉', [114.31, 30.59]],
  ['西安', [108.94, 34.34]],
  ['天津', [117.20, 39.08]],
  ['郑州', [113.63, 34.75]],
  ['长沙', [112.94, 28.23]],
  ['青岛', [120.38, 36.07]],
  ['济南', [117.12, 36.65]],
  ['福州', [119.30, 26.07]],
  ['厦门', [118.09, 24.48]],
  ['合肥', [117.23, 31.82]],
  ['沈阳', [123.43, 41.80]],
  ['大连', [121.61, 38.91]],
  ['哈尔滨', [126.53, 45.80]],
  ['长春', [125.32, 43.82]],
  ['昆明', [102.83, 24.88]],
  ['南宁', [108.37, 22.82]],
  ['贵阳', [106.63, 26.65]],
  ['海口', [110.20, 20.04]],
  ['南昌', [115.86, 28.68]],
  ['太原', [112.55, 37.87]],
  ['石家庄', [114.51, 38.04]],
  ['兰州', [103.83, 36.06]],
  ['乌鲁木齐', [87.62, 43.83]],
  ['呼和浩特', [111.75, 40.84]],
  ['银川', [106.23, 38.49]],
  ['西宁', [101.78, 36.62]],
  ['拉萨', [91.17, 29.65]],
  // Province fallbacks
  ['广东', [113.26, 23.13]],
  ['浙江', [120.15, 30.27]],
  ['江苏', [118.80, 32.06]],
  ['四川', [104.07, 30.66]],
  ['湖北', [114.31, 30.59]],
  ['福建', [119.30, 26.07]],
  ['山东', [117.12, 36.65]],
  ['河南', [113.63, 34.75]],
  ['湖南', [112.94, 28.23]],
  ['陕西', [108.94, 34.34]],
  ['河北', [114.51, 38.04]],
  ['安徽', [117.23, 31.82]],
  ['辽宁', [123.43, 41.80]],
  ['江西', [115.86, 28.68]],
  ['广西', [108.37, 22.82]],
  ['云南', [102.83, 24.88]],
  ['贵州', [106.63, 26.65]],
  ['山西', [112.55, 37.87]],
  ['黑龙江', [126.53, 45.80]],
  ['吉林', [125.32, 43.82]],
  ['甘肃', [103.83, 36.06]],
  ['海南', [110.20, 20.04]],
  ['内蒙古', [111.75, 40.84]],
  ['新疆', [87.62, 43.83]],
  ['中国', [114.31, 30.59]],
]

export function resolvePlaceCoords(parts: Array<string | undefined>): [number, number] | undefined {
  const joined = parts.filter(Boolean).join(' ')
  if (!joined) return undefined
  for (const [key, coords] of CHINA_PLACE_COORDS) {
    if (joined.includes(key)) return coords
  }
  return undefined
}

export function resolveCfColo(colo?: string): { code: string; name: string; coords: [number, number] } | null {
  if (!colo) return null
  const code = colo.trim().toUpperCase()
  const hit = CF_COLO_ATLAS[code]
  if (!hit) return null
  return { code, name: hit.name, coords: hit.coords }
}

export function classifyVisitorNetwork(visitor: Pick<LiveVisitorTelemetry, 'asn' | 'isp' | 'country'>): VisitorNetworkClass {
  const asn = visitor.asn
  const ispRaw = (visitor.isp || '').toLowerCase()
  const country = (visitor.country || '').toUpperCase()
  const isChinaMainland = country === 'CN'

  // Mainland China exact ASN backbone recognition
  if (asn === 4809 || asn === 23764 || /cn2/.test(ispRaw)) {
    return {
      carrierKey: 'CT',
      carrierName: '中国电信',
      backboneLabel: '电信 CN2 精品网 (AS4809)',
      colorHex: 0xe8c47a,
      colorCss: '#e8c47a',
      isChinaMainland,
    }
  }
  if (asn === 4134 || asn === 4812 || asn === 4816 || /chinanet|china telecom|电信/.test(ispRaw)) {
    return {
      carrierKey: 'CT',
      carrierName: '中国电信',
      backboneLabel: `电信 163 骨干网${asn ? ` (AS${asn})` : ''}`,
      colorHex: 0x38bdf8,
      colorCss: '#38bdf8',
      isChinaMainland,
    }
  }
  if (asn === 9929 || asn === 10099 || /9929|10099|cug/.test(ispRaw)) {
    return {
      carrierKey: 'CU',
      carrierName: '中国联通',
      backboneLabel: `联通 9929 / A网${asn ? ` (AS${asn})` : ''}`,
      colorHex: 0xe8c47a,
      colorCss: '#e8c47a',
      isChinaMainland,
    }
  }
  if (asn === 4837 || asn === 17621 || asn === 17622 || asn === 17623 || /china169|unicom|联通/.test(ispRaw)) {
    return {
      carrierKey: 'CU',
      carrierName: '中国联通',
      backboneLabel: `联通 169 / 4837 骨干${asn ? ` (AS${asn})` : ''}`,
      colorHex: 0xa78bfa,
      colorCss: '#a78bfa',
      isChinaMainland,
    }
  }
  if (
    asn === 9808 ||
    asn === 24400 ||
    asn === 58453 ||
    (typeof asn === 'number' && asn >= 56040 && asn <= 56048) ||
    /china mobile|cmnet|cmi|移动/.test(ispRaw)
  ) {
    return {
      carrierKey: 'CM',
      carrierName: '中国移动',
      backboneLabel: `移动 CMNET / CMI${asn ? ` (AS${asn})` : ''}`,
      colorHex: 0xf59e0b,
      colorCss: '#f59e0b',
      isChinaMainland,
    }
  }
  if (asn === 4538 || /cernet|教育/.test(ispRaw)) {
    return {
      carrierKey: 'OTHER',
      carrierName: '教育网',
      backboneLabel: '中国教育网 CERNET (AS4538)',
      colorHex: 0x34d399,
      colorCss: '#34d399',
      isChinaMainland,
    }
  }
  if (asn === 7497 || /cstnet/.test(ispRaw)) {
    return {
      carrierKey: 'OTHER',
      carrierName: '科技网',
      backboneLabel: '中国科技网 CSTNET (AS7497)',
      colorHex: 0x34d399,
      colorCss: '#34d399',
      isChinaMainland,
    }
  }
  if (asn === 139018 || asn === 7641 || /cbn|广电/.test(ispRaw)) {
    return {
      carrierKey: 'OTHER',
      carrierName: '中国广电',
      backboneLabel: `中国广电 CBN${asn ? ` (AS${asn})` : ''}`,
      colorHex: 0x38bdf8,
      colorCss: '#38bdf8',
      isChinaMainland,
    }
  }

  // Overseas / Residential / Transit ISP
  const cleanIsp = visitor.isp?.trim() || (asn ? `AS${asn}` : '未知运营商')
  return {
    carrierKey: 'OTHER',
    carrierName: cleanIsp,
    backboneLabel: asn ? `${cleanIsp} (AS${asn})` : cleanIsp,
    colorHex: 0x34d399,
    colorCss: '#34d399',
    isChinaMainland,
  }
}

/** Well-known public telecom / residential / cloud ASN -> generic network aliases */
const ASN_PROVIDER_HINTS: Record<number, string[]> = {
  4780: ['seednet', 'digital united'],
  3462: ['hinet', 'chunghwa'],
  7018: ['att', 'at&t'],
  701: ['verizon'],
  702: ['verizon'],
  22394: ['verizon'],
  7922: ['comcast', 'xfinity'],
  20115: ['charter', 'spectrum'],
  11404: ['wave', 'astound'],
  132203: ['tencent', '腾讯'],
  45090: ['tencent', '腾讯'],
  45102: ['alibaba', 'aliyun', '阿里云'],
  16509: ['amazon', 'aws'],
  15169: ['google', 'gcp'],
  8075: ['microsoft', 'azure'],
  24940: ['hetzner'],
  20473: ['vultr', 'choopa'],
  14061: ['digitalocean'],
  63949: ['linode', 'akamai'],
  16276: ['ovh'],
  21859: ['zenlayer'],
}

function stationCountryCode(station: BackboneStation): string {
  const c = (station.server?.region_country || station.country || '').trim().toUpperCase()
  return /^[A-Z]{2}$/.test(c) && c !== 'XX' ? c : ''
}

function scoreStationMatch(visitor: LiveVisitorTelemetry, station: BackboneStation): { score: number; reason: string } {
  if (station.virtual) return { score: 0, reason: '' }
  const vCountry = (visitor.country || '').trim().toUpperCase()
  const sCountry = stationCountryCode(station)
  if (!vCountry || !sCountry || vCountry !== sCountry) return { score: 0, reason: '' }

  const vIsp = (visitor.isp || '').toLowerCase()
  const vCity = `${visitor.city || ''} ${visitor.region || ''}`.toLowerCase()
  const hay = `${station.name} ${station.providerName || ''} ${station.city || ''} ${station.server?.region_city || ''} ${station.server?.region_name || ''}`.toLowerCase()
  let score = 0
  const reasons: string[] = []

  // 1. ASN signature match (strongest!)
  if (visitor.asn && ASN_PROVIDER_HINTS[visitor.asn]) {
    const tokens = ASN_PROVIDER_HINTS[visitor.asn]
    if (tokens.some((tok) => hay.includes(tok))) {
      score += 70
      reasons.push(`AS${visitor.asn}`)
    }
  }

  // 2. Direct ISP / Provider token overlap
  const providerTokens = [
    ...(station.providerName || '').toLowerCase().split(/[^a-z0-9\u4e00-\u9fa5&]+/),
    ...station.name.toLowerCase().split(/[^a-z0-9\u4e00-\u9fa5&]+/),
  ].filter((t) => t.length >= 3 && !['the', 'inc', 'llc', 'ltd', 'com', 'net', 'isp', 'vps', 'cloud', 'host', 'pro', 'lite', 'bgp', 'line', 'node', '洛杉矶', '台北', '香港', '东京', '新加坡', '达拉斯', '西雅图', '家宽', '线路', '三网优化', '回程'].includes(t))

  if (vIsp) {
    for (const tok of providerTokens) {
      if (vIsp.includes(tok) || (tok === 'att' && vIsp.includes('at&t'))) {
        score += 55
        reasons.push(station.providerName || tok)
        break
      }
    }
  }

  // 3. Generic global city proximity boost (only matters when ASN/ISP already matched!)
  if (score > 0) {
    const cityCandidates = [station.server?.region_city, station.city, station.cityZh]
      .filter((c): c is string => Boolean(c && c.trim().length >= 3))
      .map((c) => c.trim())
    const matchedCity = cityCandidates.find((c) => vCity.includes(c.toLowerCase()))
    if (matchedCity) {
      score += 18
      reasons.push(matchedCity)
    } else if ((vCity.includes('new taipei') || vCity.includes('banqiao')) && (hay.includes('banqiao') || hay.includes('new taipei'))) {
      score += 18
      reasons.push('新北')
    }
    if (station.online) score += 6
  }

  return { score, reason: reasons.join(' · ') }
}

function buildCarrierHints(carrierKey: 'CT' | 'CU' | 'CM', graph: BackboneGraph): CarrierFleetHint[] {
  const realStations = graph.stations.filter((s) => !s.virtual && s.online)
  const carrierField = carrierKey === 'CT' ? 'telecom' : carrierKey === 'CU' ? 'unicom' : 'mobile'
  const carrierRe = carrierKey === 'CT' ? /电信|telecom|ct/i : carrierKey === 'CU' ? /联通|unicom|cu/i : /移动|mobile|cm/i

  const getStationMs = (st: BackboneStation): number | null => {
    const match = (st.server?.ping || []).find((p) => carrierRe.test(`${p.label} ${p.isp || ''}`) && p.current_ms > 0)
    if (match) return Math.round(match.current_ms)
    return st.pingMs != null && st.pingMs > 0 ? Math.round(st.pingMs) : null
  }
  const getRouteLabel = (st: BackboneStation): string => {
    const hit = (st.server?.return_routes || []).find((r) => r.carrier === carrierField)
    const raw = hit?.route_type?.trim()
    if (raw) return /^(unknown|回程未知)$/i.test(raw) ? '未知' : raw
    const p = resolveStationCarrier(st)
    return p.shortTag
  }

  // Dynamically pick up to 3 distinct hubs from the actual online fleet (works worldwide, not just HK/JP/LA!)
  const byHub = new Map<string, BackboneStation[]>()
  for (const st of realStations) {
    if (st.country === 'CN') continue
    const arr = byHub.get(st.code) ?? []
    arr.push(st)
    byHub.set(st.code, arr)
  }

  const scored = [...byHub.values()].map((list) => {
    const best = [...list].sort((a, b) => {
      const aIepl = resolveStationCarrier(a).kind === 'iepl' ? 1 : 0
      const bIepl = resolveStationCarrier(b).kind === 'iepl' ? 1 : 0
      if (aIepl !== bIepl) return bIepl - aIepl
      const aTier = resolveStationCarrier(a).kind === 'tri-premium' ? 1 : 0
      const bTier = resolveStationCarrier(b).kind === 'tri-premium' ? 1 : 0
      if (aTier !== bTier) return bTier - aTier
      return (getStationMs(a) ?? 999) - (getStationMs(b) ?? 999)
    })[0]
    return { station: best, ms: getStationMs(best), isIepl: resolveStationCarrier(best).kind === 'iepl' }
  })

  scored.sort((a, b) => {
    if (a.isIepl !== b.isIepl) return Number(b.isIepl) - Number(a.isIepl)
    return (a.ms ?? 999) - (b.ms ?? 999)
  })

  return scored.slice(0, 3).map(({ station, ms, isIepl }) => ({
    destLabel: station.cityZh || station.city || station.code,
    flag: countryFlag(station.country),
    stationName: station.name,
    stationId: station.id,
    routeTag: getRouteLabel(station),
    estMs: ms,
    isIepl,
  }))
}

/**
 * Analyze a real visitor's telemetry + optional direct-CN split-tunnel probe
 * against the live probe fleet & forward chains.
 */
export function analyzeVisitorRoute(
  visitor: LiveVisitorTelemetry,
  directProbe: DirectOriginProbe | null,
  graph: BackboneGraph,
  forwardChains?: ForwardChainData[],
): VisitorRouteAnalysis {
  const network = classifyVisitorNetwork(visitor)
  const coloInfo = resolveCfColo(visitor.colo)

  // Visitor exact coordinates (prefer CF lat/lon, fallback to colo or city)
  const hasLatLon =
    typeof visitor.lat === 'number' &&
    Number.isFinite(visitor.lat) &&
    typeof visitor.lon === 'number' &&
    Number.isFinite(visitor.lon) &&
    !(visitor.lat === 0 && visitor.lon === 0)
  const visitorCoords: [number, number] | null = hasLatLon
    ? [visitor.lon!, visitor.lat!]
    : coloInfo?.coords || resolvePlaceCoords([visitor.city, visitor.region]) || null

  const isSplitTunnel = Boolean(
    directProbe &&
      directProbe.status === 'ok' &&
      directProbe.ip &&
      visitor.ip &&
      visitor.ip !== 'UNKNOWN' &&
      directProbe.ip.trim() !== visitor.ip.trim(),
  )

  // 1. Score all live fleet stations against real visitor ASN / ISP / Country / City
  let bestStation: BackboneStation | null = null
  let bestScore = 0
  let bestReason = ''
  for (const st of graph.stations) {
    const res = scoreStationMatch(visitor, st)
    if (res.score > bestScore) {
      bestScore = res.score
      bestStation = st
      bestReason = res.reason
    }
  }

  // 2. If matched a fleet station (score >= 55 => verified provider/ASN + country), find real forward chain
  let matchedChain: ForwardChainData | null = null
  if (bestStation && bestScore >= 55 && Array.isArray(forwardChains) && forwardChains.length > 0) {
    // Prefer chain where this station is the exit (landing/residential IP!)
    const asExit = forwardChains.filter((ch) =>
      ch.groups.some((g) => g.role === 'exit' && g.servers.some((s) => s.name === bestStation!.name)),
    )
    if (asExit.length > 0) {
      matchedChain = asExit[0]
    } else {
      const asAny = forwardChains.filter((ch) =>
        ch.groups.some((g) => g.servers.some((s) => s.name === bestStation!.name)),
      )
      if (asAny.length > 0) matchedChain = asAny[0]
    }
  }

  const stationByName = new Map<string, BackboneStation>()
  for (const s of graph.stations) stationByName.set(s.name, s)

  const hops: VisitorTraceHop[] = []
  const directOriginCoords = isSplitTunnel ? directProbe?.coords : undefined

  // Hop 0: Direct domestic origin (only when real split-tunnel proved directIp !== exitIp!)
  if (isSplitTunnel && directProbe?.ip && directOriginCoords) {
    const locStr = [directProbe.region, directProbe.city].filter(Boolean).join(' ') || directProbe.country || '直连入口'
    hops.push({
      id: 'direct-origin',
      label: `真实来源 · ${locStr}`,
      sub: `${directProbe.ip}${directProbe.isp ? ` · ${directProbe.isp}` : ''}`,
      coords: directOriginCoords,
      role: 'direct-origin',
    })
  }

  // Case A: Matched a real forward chain in our fleet!
  if (bestStation && bestScore >= 55 && matchedChain) {
    matchedChain.groups.forEach((grp, gIdx) => {
      const preferredSrv =
        grp.servers.find((s) => s.name === bestStation!.name) ||
        grp.servers.find((s) => s.healthy) ||
        grp.servers[0]
      const st = preferredSrv ? stationByName.get(preferredSrv.name) : undefined
      const isExit = grp.role === 'exit'
      const coords: [number, number] = isExit && visitorCoords ? visitorCoords : st?.coords || visitorCoords || [114.17, 22.32]
      const isIepl = Boolean(st && resolveStationCarrier(st).kind === 'iepl') || /iepl|iplc|专线/i.test(`${grp.name} ${preferredSrv?.name || ''}`)
      hops.push({
        id: `chain-${gIdx}-${grp.name}`,
        label: isExit ? bestStation!.name : grp.servers.length > 1 ? `${grp.name} (${preferredSrv?.name || ''})` : preferredSrv?.name || grp.name,
        sub: isExit
          ? `当前命中出口 · ${visitor.ip}`
          : grp.role === 'entry'
            ? isIepl
              ? 'IEPL 专线入口'
              : '优化中转入口'
            : '链路上游中继',
        coords,
        role: grp.role === 'entry' ? 'entry' : grp.role === 'mid' ? 'mid' : 'exit',
        stationId: st?.id,
        isIepl,
        ms: grp.to_next_ms > 0 ? Math.round(grp.to_next_ms) : undefined,
      })
    })
  } else if (bestStation && bestScore >= 55) {
    // Case B: Direct match to one of the fleet stations (not behind an upstream forward chain)
    const isIepl = resolveStationCarrier(bestStation).kind === 'iepl'
    hops.push({
      id: `node-${bestStation.id}`,
      label: bestStation.name,
      sub: `命中本机群节点 · ${visitor.ip}`,
      coords: visitorCoords || bestStation.coords,
      role: 'exit',
      stationId: bestStation.id,
      isIepl,
    })
  } else if (visitorCoords) {
    // Case C & D: Mainland China direct OR external proxy/overseas
    const uniquePlaces = Array.from(new Set([visitor.city, visitor.region, visitor.country].filter(Boolean) as string[]))
    const place = uniquePlaces.slice(0, 2).join(', ') || '当前访问点'
    hops.push({
      id: 'visitor-ip',
      label: network.isChinaMainland ? `${visitor.city || visitor.region || '中国大陆'} · ${network.carrierName}` : place,
      sub: `${visitor.ip} · ${network.backboneLabel}`,
      coords: visitorCoords,
      role: 'exit',
    })
  }

  // Final hop: Actual Cloudflare Edge PoP reached by the request!
  if (coloInfo) {
    const last = hops[hops.length - 1]
    const dist =
      last && coloInfo
        ? Math.hypot(last.coords[0] - coloInfo.coords[0], last.coords[1] - coloInfo.coords[1])
        : 99
    // Slightly nudge CF edge marker if co-located in the exact same city so the edge arc/badge stays readable
    const edgeCoords: [number, number] =
      dist < 0.8 ? [coloInfo.coords[0] + 1.15, coloInfo.coords[1] - 0.65] : coloInfo.coords
    const showHttpRtt = visitor.http_rtt_ms != null && visitor.source !== 'local-preview'
    hops.push({
      id: `cf-${coloInfo.code}`,
      label: `CF 边缘 · ${coloInfo.code} ${coloInfo.name}`,
      sub: [
        visitor.tcp_rtt_ms != null ? `${visitor.source === 'local-preview' ? 'CF 实测' : 'TCP'} ${Math.round(visitor.tcp_rtt_ms)}ms` : null,
        showHttpRtt ? `HTTP ${Math.round(visitor.http_rtt_ms!)}ms` : null,
        visitor.http_protocol,
      ]
        .filter(Boolean)
        .join(' · '),
      coords: edgeCoords,
      role: 'cf-edge',
      ms: visitor.tcp_rtt_ms ?? (showHttpRtt ? visitor.http_rtt_ms : undefined),
    })
  }

  const carrierHints =
    network.isChinaMainland && network.carrierKey !== 'OTHER' ? buildCarrierHints(network.carrierKey, graph) : []

  if (bestStation && bestScore >= 55 && matchedChain) {
    return {
      kind: 'fleet-chain',
      confidence: 'exact',
      isSplitTunnel,
      headline: `命中本机群转发链 · ${bestStation.name}`,
      subline: matchedChain.name,
      matchReason: bestReason,
      network,
      visitorCoords,
      coloInfo,
      matchedStation: bestStation,
      matchedChain,
      hops,
      carrierHints,
    }
  }

  if (bestStation && bestScore >= 55) {
    return {
      kind: 'fleet-node',
      confidence: 'exact',
      isSplitTunnel,
      headline: `命中本机群节点 · ${bestStation.name}`,
      subline: `${network.backboneLabel} → CF ${coloInfo?.code || visitor.colo || 'Edge'}`,
      matchReason: bestReason,
      network,
      visitorCoords,
      coloInfo,
      matchedStation: bestStation,
      matchedChain: null,
      hops,
      carrierHints,
    }
  }

  if (network.isChinaMainland) {
    return {
      kind: 'china-direct',
      confidence: 'none',
      isSplitTunnel,
      headline: `大陆直连访问 · ${network.backboneLabel}`,
      subline: `实际接入 CF ${coloInfo ? `${coloInfo.code} (${coloInfo.name})` : visitor.colo || '边缘节点'}`,
      network,
      visitorCoords,
      coloInfo,
      matchedStation: null,
      matchedChain: null,
      hops,
      carrierHints,
    }
  }

  return {
    kind: 'proxy-external',
    confidence: 'none',
    isSplitTunnel,
    headline: isSplitTunnel ? '分流代理出口 · 外部/未匹配节点' : '海外直连 / 外部代理访问',
    subline: `${network.backboneLabel} → CF ${coloInfo ? `${coloInfo.code} (${coloInfo.name})` : visitor.colo || 'Edge'}`,
    network,
    visitorCoords,
    coloInfo,
    matchedStation: null,
    matchedChain: null,
    hops,
    carrierHints,
  }
}

async function fetchJsonWithTimeout<T>(url: string, ms: number): Promise<T> {
  const ctrl = new AbortController()
  const tid = setTimeout(() => ctrl.abort(), ms)
  try {
    const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' })
    if (!res.ok) {
      // monitor 主题的本地接口用一行纯文本说明原因（如站点未经 Cloudflare 代理），照原样显示
      const reason = res.headers.get('content-type')?.startsWith('text/plain') ? (await res.text()).trim() : ''
      throw new Error(reason || `HTTP ${res.status}`)
    }
    return (await res.json()) as T
  } finally {
    clearTimeout(tid)
  }
}

/**
 * Fetch real-time visitor IP/ASN/PoP from same-origin /api/visitor (zero third-party leak by default),
 * plus an optional opt-in domestic direct-IP split-tunnel probe when explicitly enabled by the visitor.
 */
export async function fetchLiveVisitorBundle(options: {
  includeDirectProbe: boolean
  forceRefresh?: boolean
}): Promise<{
  visitor: LiveVisitorTelemetry | null
  direct: DirectOriginProbe
  error: string | null
}> {
  const q = options.forceRefresh ? '?refresh=1' : ''
  let visitor: LiveVisitorTelemetry | null = null
  let error: string | null = null

  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now()
  try {
    const raw = await fetchJsonWithTimeout<LiveVisitorTelemetry>(`/api/visitor${q}`, 6000)
    const elapsed = Math.max(1, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0))
    visitor = {
      ...raw,
      ip: raw.ip || 'UNKNOWN',
      http_rtt_ms: raw.http_rtt_ms ?? elapsed,
    }
  } catch (e) {
    error = e instanceof Error ? e.message : '无法获取实时访客信息'
  }

  const direct: DirectOriginProbe = options.includeDirectProbe
    ? await (async (): Promise<DirectOriginProbe> => {
        const d0 = typeof performance !== 'undefined' ? performance.now() : Date.now()
        try {
          const d = await fetchJsonWithTimeout<{ ret?: string; data?: { ip?: string; location?: string[] } }>(
            'https://myip.ipip.net/json',
            4000,
          )
          const rttMs = Math.max(1, Math.round((typeof performance !== 'undefined' ? performance.now() : Date.now()) - d0))
          if (d?.ret === 'ok' && d.data?.ip) {
            const loc = Array.isArray(d.data.location) ? d.data.location : []
            const country = loc[0] || ''
            const region = loc[1] || ''
            const city = loc[2] || ''
            const isp = loc[4] || loc[3] || ''
            const label = [country, region, city, isp].filter(Boolean).join(' · ')
            const coords = resolvePlaceCoords([city, region, country])
            return { status: 'ok', ip: d.data.ip, country, region, city, isp, label, coords, rttMs }
          }
          return { status: 'unavailable' }
        } catch {
          return { status: 'unavailable' }
        }
      })()
    : { status: 'disabled' }

  return {
    visitor,
    direct,
    error,
  }
}
