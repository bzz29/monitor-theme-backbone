import { geoDistance } from 'd3-geo'
import type { ForwardChainData, ProbePayload, ProbeServer } from '../types.ts'
import { enrichForwardChains } from '../forward-enrich.ts'
import { classifyServer, type ServerCategoryKey } from '../server-categories.ts'
import { globeCountryCode } from '../globe-regions.ts'
import { buildRealisticCorridorWaypoints, classifyMacroRegion } from './subsea-atlas.ts'

export const SPEED_OF_LIGHT_KM_S = 299792.458
const EARTH_RADIUS_KM = 6371

export interface GeoLocation {
  code: string
  city: string
  cityZh: string
  country: string
  coords: [number, number] // [lon, lat]
}

export interface BackboneStation {
  id: string
  serverIndex: number | null
  name: string
  shortName: string
  code: string
  city: string
  cityZh: string
  country: string
  coords: [number, number]
  baseCoords: [number, number]
  category: ServerCategoryKey
  online: boolean
  virtual: boolean
  uploadSpeed: number
  downloadSpeed: number
  cpuPct?: number
  memPct?: number
  pingMs?: number
  providerName?: string
  returnRouteSummary?: string
  server?: ProbeServer
}

export interface BackboneHub {
  code: string
  city: string
  cityZh: string
  country: string
  coords: [number, number]
  stations: BackboneStation[]
  realCount: number
  onlineCount: number
  relayCount: number
  landingCount: number
  bestPingMs?: number
}

export interface BackboneFiber {
  id: string
  label: string
  fromId: string
  toId: string
  /** Latency in ms (real controller/agent measurement when measured=true, geodesic estimate otherwise). */
  latencyMs: number
  measured: boolean
  distanceKm: number
  kind: 'subsea' | 'terrestrial' | 'ambient'
  healthy: boolean
  lossPct: number
  chainNames: string[]
  /** Waypoints [lon, lat][] for realistic submarine/terrestrial routing curves. */
  waypoints: [number, number][]
  /** Number of parallel ambient strands to render for bundle density. */
  strands: number
}

export interface BackboneRoutePreset {
  id: string
  label: string
  fromId: string
  toId: string
  chainName?: string
  preferredHopIds: string[]
  e2eMs?: number
  lossPct?: number
}

export interface OutageScenario {
  id: string
  label: string
  subtitle: string
  cutIds: string[]
}

export interface TracerouteHop {
  fiberId: string
  label: string
  fromId: string
  toId: string
  fromCode: string
  toCode: string
  latencyMs: number
  measured: boolean
  distanceKm: number
  velocityKmS: number
  percentC: number
  kind: 'subsea' | 'terrestrial' | 'ambient'
  fault: boolean
  faultReason?: string
  affectedCount?: number
}

export interface ActiveRouteTelemetry {
  from: BackboneStation | null
  to: BackboneStation | null
  reachable: boolean
  rerouted: boolean
  primaryMs: number
  rttMs: number
  baselineMs: number
  deltaMs: number
  distanceKm: number
  velocityKmS: number
  percentC: number
  hops: TracerouteHop[]
  faultHops: TracerouteHop[]
  activeFiberIds: Set<string>
  faultFiberIds: Set<string>
  sparkline: Array<{ label: string; velocityKmS: number; latencyMs: number }>
}

export interface BackboneGraph {
  stations: BackboneStation[]
  stationMap: Map<string, BackboneStation>
  hubs: BackboneHub[]
  hubMap: Map<string, BackboneHub>
  fibers: BackboneFiber[]
  fiberMap: Map<string, BackboneFiber>
  presets: BackboneRoutePreset[]
  scenarios: OutageScenario[]
  chinaCentric: boolean
  totalUpSpeed: number
  totalDownSpeed: number
  realStationCount: number
  onlineStationCount: number
  relayCount: number
  subseaCount: number
  terrestrialCount: number
}

const CITY_MATCHERS: ReadonlyArray<{ country?: string; pattern: RegExp; geo: GeoLocation }> = [
  // North America — US & Canada
  { country: 'US', pattern: /delaware|newark|\bewr\b|virginia|ashburn|\biad\b|特拉华|美东/i, geo: { code: 'EWR', city: 'Newark, US', cityZh: '美东', country: 'US', coords: [-75.75, 39.68] } },
  { country: 'US', pattern: /纽约|new\s*york|manhattan|buffalo|\bnyc\b|\bjfk\b/i, geo: { code: 'NYC', city: 'New York', cityZh: '纽约', country: 'US', coords: [-74.01, 40.71] } },
  { country: 'US', pattern: /波士顿|boston|\bbos\b/i, geo: { code: 'BOS', city: 'Boston', cityZh: '波士顿', country: 'US', coords: [-71.06, 42.36] } },
  { country: 'US', pattern: /迈阿密|佛罗里达|miami|florida|\bmia\b/i, geo: { code: 'MIA', city: 'Miami', cityZh: '迈阿密', country: 'US', coords: [-80.19, 25.76] } },
  { country: 'US', pattern: /亚特兰大|atlanta|georgia|\batl\b/i, geo: { code: 'ATL', city: 'Atlanta', cityZh: '亚特兰大', country: 'US', coords: [-84.39, 33.75] } },
  { country: 'US', pattern: /芝加哥|chicago|illinois|\bord\b|\bchi\b/i, geo: { code: 'ORD', city: 'Chicago', cityZh: '芝加哥', country: 'US', coords: [-87.63, 41.88] } },
  { country: 'US', pattern: /德州|达拉斯|休斯顿|奥斯汀|texas|dallas|houston|austin|\bdfw\b|\bdal\b|\biah\b/i, geo: { code: 'DAL', city: 'Dallas', cityZh: '达拉斯', country: 'US', coords: [-96.8, 32.78] } },
  { country: 'US', pattern: /丹佛|科罗拉多|denver|colorado|\bden\b/i, geo: { code: 'DEN', city: 'Denver', cityZh: '丹佛', country: 'US', coords: [-104.99, 39.74] } },
  { country: 'US', pattern: /盐湖城|utah|salt\s*lake|\bslc\b/i, geo: { code: 'SLC', city: 'Salt Lake City', cityZh: '盐湖城', country: 'US', coords: [-111.89, 40.76] } },
  { country: 'US', pattern: /凤凰城|亚利桑那|phoenix|arizona|\bphx\b/i, geo: { code: 'PHX', city: 'Phoenix', cityZh: '凤凰城', country: 'US', coords: [-112.07, 33.45] } },
  { country: 'US', pattern: /拉斯维加斯|las\s*vegas|nevada|\blas\b/i, geo: { code: 'LAS', city: 'Las Vegas', cityZh: '拉斯维加斯', country: 'US', coords: [-115.14, 36.17] } },
  { country: 'US', pattern: /西雅图|波特兰|俄勒冈|华盛顿州|washington|seattle|woodinville|portland|oregon|hillsboro|\bsea\b|\bpdx\b/i, geo: { code: 'SEA', city: 'Seattle', cityZh: '西雅图', country: 'US', coords: [-122.33, 47.61] } },
  { country: 'US', pattern: /圣何塞|硅谷|旧金山|弗里蒙特|san\s*jose|san\s*francisco|fremont|silicon|\bsjc\b|\bsfo\b/i, geo: { code: 'SJC', city: 'San Jose', cityZh: '圣何塞', country: 'US', coords: [-121.89, 37.34] } },
  { country: 'US', pattern: /洛杉矶|美西|圣迭戈|圣地亚哥|los\s*angeles|california|irvine|long\s*beach|san\s*diego|\blax\b/i, geo: { code: 'LAX', city: 'Los Angeles', cityZh: '洛杉矶', country: 'US', coords: [-118.24, 34.05] } },
  { country: 'CA', pattern: /多伦多|toronto|ontario|\byyz\b/i, geo: { code: 'YYZ', city: 'Toronto', cityZh: '多伦多', country: 'CA', coords: [-79.38, 43.65] } },
  { country: 'CA', pattern: /蒙特利尔|魁北克|montreal|beauharnois|quebec|\byul\b/i, geo: { code: 'YUL', city: 'Montreal', cityZh: '蒙特利尔', country: 'CA', coords: [-73.57, 45.5] } },
  { country: 'CA', pattern: /温哥华|vancouver|\byvr\b/i, geo: { code: 'YVR', city: 'Vancouver', cityZh: '温哥华', country: 'CA', coords: [-123.12, 49.28] } },
  // Latin America
  { country: 'MX', pattern: /墨西哥|mexico|queretaro|\bmex\b/i, geo: { code: 'MEX', city: 'Mexico City', cityZh: '墨西哥城', country: 'MX', coords: [-99.13, 19.43] } },
  { country: 'BR', pattern: /圣保罗|巴西|sao\s*paulo|são\s*paulo|brazil|\bgru\b/i, geo: { code: 'GRU', city: 'Sao Paulo', cityZh: '圣保罗', country: 'BR', coords: [-46.63, -23.55] } },
  { country: 'CL', pattern: /圣地亚哥|智利|santiago|chile|\bscl\b/i, geo: { code: 'SCL', city: 'Santiago', cityZh: '圣地亚哥', country: 'CL', coords: [-70.67, -33.45] } },
  { country: 'AR', pattern: /布宜诺斯艾利斯|阿根廷|buenos\s*aires|argentina|\beze\b/i, geo: { code: 'EZE', city: 'Buenos Aires', cityZh: '布宜诺斯艾利斯', country: 'AR', coords: [-58.38, -34.6] } },
  { country: 'CO', pattern: /波哥大|哥伦比亚|bogota|bogotá|colombia|\bbog\b/i, geo: { code: 'BOG', city: 'Bogota', cityZh: '波哥大', country: 'CO', coords: [-74.07, 4.71] } },
  // Europe
  { country: 'GB', pattern: /曼彻斯特|manchester|\bman\b/i, geo: { code: 'MAN', city: 'Manchester', cityZh: '曼彻斯特', country: 'GB', coords: [-2.24, 53.48] } },
  { country: 'GB', pattern: /伦敦|英国|london|coventry|maidenhead|\blon\b|\blhr\b/i, geo: { code: 'LON', city: 'London', cityZh: '伦敦', country: 'GB', coords: [-0.13, 51.51] } },
  { country: 'IE', pattern: /都柏林|爱尔兰|dublin|ireland|\bdub\b/i, geo: { code: 'DUB', city: 'Dublin', cityZh: '都柏林', country: 'IE', coords: [-6.26, 53.35] } },
  { country: 'NL', pattern: /阿姆斯特丹|荷兰|鹿特丹|amsterdam|rotterdam|dronten|netherlands|eygelshoven|\bams\b/i, geo: { code: 'AMS', city: 'Amsterdam', cityZh: '阿姆斯特丹', country: 'NL', coords: [4.9, 52.37] } },
  { country: 'FR', pattern: /鲁贝|格拉沃利讷|里尔|roubaix|gravelines|lille|\brbx\b/i, geo: { code: 'RBX', city: 'Roubaix', cityZh: '法国鲁贝', country: 'FR', coords: [3.17, 50.69] } },
  { country: 'FR', pattern: /马赛|marseille|\bmrs\b/i, geo: { code: 'MRS', city: 'Marseille', cityZh: '马赛', country: 'FR', coords: [5.37, 43.3] } },
  { country: 'FR', pattern: /斯特拉斯堡|strasbourg|\bsxb\b/i, geo: { code: 'SXB', city: 'Strasbourg', cityZh: '斯特拉斯堡', country: 'FR', coords: [7.75, 48.57] } },
  { country: 'FR', pattern: /巴黎|法国|paris|france|\bpar\b|\bcdg\b/i, geo: { code: 'PAR', city: 'Paris', cityZh: '巴黎', country: 'FR', coords: [2.35, 48.86] } },
  { country: 'DE', pattern: /纽伦堡|法尔肯施泰因|慕尼黑|nuremberg|nürnberg|falkenstein|munich|\bnue\b|\bfsn\b|\bmuc\b/i, geo: { code: 'NUE', city: 'Nuremberg', cityZh: '纽伦堡', country: 'DE', coords: [11.08, 49.45] } },
  { country: 'DE', pattern: /柏林|汉堡|berlin|hamburg|\bber\b|\bham\b/i, geo: { code: 'BER', city: 'Berlin', cityZh: '柏林', country: 'DE', coords: [13.4, 52.52] } },
  { country: 'DE', pattern: /法兰克福|德国|frankfurt|germany|dusseldorf|düsseldorf|\bfra\b/i, geo: { code: 'FRA', city: 'Frankfurt', cityZh: '法兰克福', country: 'DE', coords: [8.68, 50.11] } },
  { country: 'CH', pattern: /苏黎世|瑞士|日内瓦|zurich|zürich|geneva|switzerland|\bzrh\b/i, geo: { code: 'ZRH', city: 'Zurich', cityZh: '苏黎世', country: 'CH', coords: [8.54, 47.37] } },
  { country: 'IT', pattern: /米兰|罗马|意大利|milan|milano|rome|italy|\bmil\b|\bmxp\b/i, geo: { code: 'MIL', city: 'Milan', cityZh: '米兰', country: 'IT', coords: [9.19, 45.46] } },
  { country: 'ES', pattern: /马德里|巴塞罗那|西班牙|madrid|barcelona|spain|\bmad\b/i, geo: { code: 'MAD', city: 'Madrid', cityZh: '马德里', country: 'ES', coords: [-3.7, 40.42] } },
  { country: 'PT', pattern: /里斯本|葡萄牙|lisbon|lisboa|portugal|\blis\b/i, geo: { code: 'LIS', city: 'Lisbon', cityZh: '里斯本', country: 'PT', coords: [-9.14, 38.72] } },
  { country: 'SE', pattern: /斯德哥尔摩|瑞典|stockholm|sweden|\bsto\b|\barn\b/i, geo: { code: 'STO', city: 'Stockholm', cityZh: '斯德哥尔摩', country: 'SE', coords: [18.07, 59.33] } },
  { country: 'FI', pattern: /赫尔辛基|芬兰|helsinki|finland|\bhel\b/i, geo: { code: 'HEL', city: 'Helsinki', cityZh: '赫尔辛基', country: 'FI', coords: [24.94, 60.17] } },
  { country: 'NO', pattern: /奥斯陆|挪威|oslo|norway|\bosl\b/i, geo: { code: 'OSL', city: 'Oslo', cityZh: '奥斯陆', country: 'NO', coords: [10.75, 59.91] } },
  { country: 'DK', pattern: /哥本哈根|丹麦|copenhagen|denmark|\bcph\b/i, geo: { code: 'CPH', city: 'Copenhagen', cityZh: '哥本哈根', country: 'DK', coords: [12.57, 55.68] } },
  { country: 'PL', pattern: /华沙|波兰|warsaw|poland|\bwaw\b/i, geo: { code: 'WAW', city: 'Warsaw', cityZh: '华沙', country: 'PL', coords: [21.01, 52.23] } },
  { country: 'AT', pattern: /维也纳|奥地利|vienna|austria|\bvie\b/i, geo: { code: 'VIE', city: 'Vienna', cityZh: '维也纳', country: 'AT', coords: [16.37, 48.21] } },
  { country: 'CZ', pattern: /布拉格|捷克|prague|czech|\bprg\b/i, geo: { code: 'PRG', city: 'Prague', cityZh: '布拉格', country: 'CZ', coords: [14.44, 50.08] } },
  { country: 'BE', pattern: /布鲁塞尔|比利时|brussels|belgium|\bbru\b/i, geo: { code: 'BRU', city: 'Brussels', cityZh: '布鲁塞尔', country: 'BE', coords: [4.35, 50.85] } },
  { country: 'LU', pattern: /卢森堡|luxembourg|\blux\b/i, geo: { code: 'LUX', city: 'Luxembourg', cityZh: '卢森堡', country: 'LU', coords: [6.13, 49.61] } },
  { country: 'RO', pattern: /布加勒斯特|罗马尼亚|bucharest|romania|\botp\b/i, geo: { code: 'OTP', city: 'Bucharest', cityZh: '布加勒斯特', country: 'RO', coords: [26.1, 44.43] } },
  { country: 'BG', pattern: /索非亚|保加利亚|sofia|bulgaria|\bsof\b/i, geo: { code: 'SOF', city: 'Sofia', cityZh: '索非亚', country: 'BG', coords: [23.32, 42.7] } },
  { country: 'GR', pattern: /雅典|希腊|athens|greece|\bath\b/i, geo: { code: 'ATH', city: 'Athens', cityZh: '雅典', country: 'GR', coords: [23.73, 37.98] } },
  { country: 'TR', pattern: /伊斯坦布尔|土耳其|istanbul|turkey|türkiye|\bist\b/i, geo: { code: 'IST', city: 'Istanbul', cityZh: '伊斯坦布尔', country: 'TR', coords: [28.98, 41.01] } },
  { country: 'RU', pattern: /圣彼得堡|saint\s*petersburg|\bled\b/i, geo: { code: 'LED', city: 'St. Petersburg', cityZh: '圣彼得堡', country: 'RU', coords: [30.34, 59.93] } },
  { country: 'RU', pattern: /海参崴|符拉迪沃斯托克|伯力|vladivostok|khabarovsk|\bvvo\b/i, geo: { code: 'VVO', city: 'Vladivostok', cityZh: '海参崴', country: 'RU', coords: [131.89, 43.12] } },
  { country: 'RU', pattern: /莫斯科|俄罗斯|moscow|russia|\bmow\b|\bsvo\b/i, geo: { code: 'MOW', city: 'Moscow', cityZh: '莫斯科', country: 'RU', coords: [37.62, 55.76] } },
  // Middle East & Africa
  { country: 'AE', pattern: /迪拜|阿联酋|阿布扎比|dubai|fujairah|abu\s*dhabi|uae|\bdxb\b/i, geo: { code: 'DXB', city: 'Dubai', cityZh: '迪拜', country: 'AE', coords: [55.27, 25.2] } },
  { country: 'BH', pattern: /巴林|bahrain|\bbah\b/i, geo: { code: 'BAH', city: 'Bahrain', cityZh: '巴林', country: 'BH', coords: [50.56, 26.23] } },
  { country: 'SA', pattern: /利雅得|沙特|riyadh|jeddah|saudi|\bruh\b/i, geo: { code: 'RUH', city: 'Riyadh', cityZh: '利雅得', country: 'SA', coords: [46.68, 24.71] } },
  { country: 'IL', pattern: /特拉维夫|以色列|tel\s*aviv|israel|\btlv\b/i, geo: { code: 'TLV', city: 'Tel Aviv', cityZh: '特拉维夫', country: 'IL', coords: [34.78, 32.09] } },
  { country: 'EG', pattern: /开罗|埃及|cairo|egypt|\bcai\b/i, geo: { code: 'CAI', city: 'Cairo', cityZh: '开罗', country: 'EG', coords: [31.24, 30.04] } },
  { country: 'ZA', pattern: /开普敦|cape\s*town|\bcpt\b/i, geo: { code: 'CPT', city: 'Cape Town', cityZh: '开普敦', country: 'ZA', coords: [18.42, -33.92] } },
  { country: 'ZA', pattern: /约翰内斯堡|南非|johannesburg|south\s*africa|\bjnb\b/i, geo: { code: 'JNB', city: 'Johannesburg', cityZh: '约翰内斯堡', country: 'ZA', coords: [28.05, -26.2] } },
  { country: 'NG', pattern: /拉各斯|尼日利亚|lagos|nigeria|\blos\b/i, geo: { code: 'LOS', city: 'Lagos', cityZh: '拉各斯', country: 'NG', coords: [3.38, 6.52] } },
  { country: 'KE', pattern: /内罗毕|肯尼亚|nairobi|kenya|\bnbo\b/i, geo: { code: 'NBO', city: 'Nairobi', cityZh: '内罗毕', country: 'KE', coords: [36.82, -1.29] } },
  // South & Southeast Asia
  { country: 'IN', pattern: /新德里|德里|delhi|noida|\bdel\b/i, geo: { code: 'DEL', city: 'New Delhi', cityZh: '新德里', country: 'IN', coords: [77.21, 28.61] } },
  { country: 'IN', pattern: /班加罗尔|bengaluru|bangalore|\bblr\b/i, geo: { code: 'BLR', city: 'Bengaluru', cityZh: '班加罗尔', country: 'IN', coords: [77.59, 12.97] } },
  { country: 'IN', pattern: /钦奈|chennai|\bmaa\b/i, geo: { code: 'MAA', city: 'Chennai', cityZh: '钦奈', country: 'IN', coords: [80.27, 13.08] } },
  { country: 'IN', pattern: /孟买|印度|mumbai|india|\bbom\b/i, geo: { code: 'BOM', city: 'Mumbai', cityZh: '孟买', country: 'IN', coords: [72.88, 19.08] } },
  { country: 'SG', pattern: /新加坡|singapore|\bsin\b|\bsg\b/i, geo: { code: 'SIN', city: 'Singapore', cityZh: '新加坡', country: 'SG', coords: [103.82, 1.35] } },
  { country: 'MY', pattern: /吉隆坡|马来西亚|kuala\s*lumpur|malaysia|johor|\bkul\b/i, geo: { code: 'KUL', city: 'Kuala Lumpur', cityZh: '吉隆坡', country: 'MY', coords: [101.69, 3.14] } },
  { country: 'TH', pattern: /曼谷|泰国|bangkok|thailand|\bbkk\b/i, geo: { code: 'BKK', city: 'Bangkok', cityZh: '曼谷', country: 'TH', coords: [100.5, 13.76] } },
  { country: 'VN', pattern: /河内|hanoi|\bhan\b/i, geo: { code: 'HAN', city: 'Hanoi', cityZh: '河内', country: 'VN', coords: [105.85, 21.03] } },
  { country: 'VN', pattern: /胡志明|越南|ho\s*chi\s*minh|saigon|vietnam|\bsgn\b/i, geo: { code: 'SGN', city: 'Ho Chi Minh', cityZh: '胡志明市', country: 'VN', coords: [106.66, 10.82] } },
  { country: 'PH', pattern: /马尼拉|菲律宾|manila|philippines|\bmnl\b/i, geo: { code: 'MNL', city: 'Manila', cityZh: '马尼拉', country: 'PH', coords: [120.98, 14.6] } },
  { country: 'ID', pattern: /雅加达|印尼|印度尼西亚|jakarta|indonesia|\bcgk\b/i, geo: { code: 'CGK', city: 'Jakarta', cityZh: '雅加达', country: 'ID', coords: [106.85, -6.21] } },
  // East Asia & Oceania
  { country: 'HK', pattern: /香港|hong\s*kong|kowloon|kwun\s*tong|\bhkg\b|\bhk\b/i, geo: { code: 'HKG', city: 'Hong Kong', cityZh: '香港', country: 'HK', coords: [114.17, 22.32] } },
  { country: 'MO', pattern: /澳门|macau|macao|\bmfm\b/i, geo: { code: 'MFM', city: 'Macau', cityZh: '澳门', country: 'MO', coords: [113.54, 22.19] } },
  { country: 'TW', pattern: /台北|台湾|新北|板桥|新竹|桃园|桃園|台中|高雄|banqiao|taiwan|taipei|kaohsiung|\btpe\b|seednet|hinet/i, geo: { code: 'TPE', city: 'Taipei', cityZh: '台北', country: 'TW', coords: [121.56, 25.03] } },
  { country: 'JP', pattern: /大阪|osaka|\bosa\b|\bkix\b/i, geo: { code: 'OSA', city: 'Osaka', cityZh: '大阪', country: 'JP', coords: [135.5, 34.69] } },
  { country: 'JP', pattern: /东京|日本|tokyo|japan|\btyo\b|\bnrt\b|\bhnd\b|\bjp\b/i, geo: { code: 'TYO', city: 'Tokyo', cityZh: '东京', country: 'JP', coords: [139.69, 35.69] } },
  { country: 'KR', pattern: /首尔|韩国|釜山|seoul|busan|korea|\bsel\b|\bicn\b/i, geo: { code: 'ICN', city: 'Seoul', cityZh: '首尔', country: 'KR', coords: [126.98, 37.57] } },
  { country: 'AU', pattern: /墨尔本|melbourne|\bmel\b/i, geo: { code: 'MEL', city: 'Melbourne', cityZh: '墨尔本', country: 'AU', coords: [144.96, -37.81] } },
  { country: 'AU', pattern: /珀斯|perth|\bper\b/i, geo: { code: 'PER', city: 'Perth', cityZh: '珀斯', country: 'AU', coords: [115.86, -31.95] } },
  { country: 'AU', pattern: /悉尼|澳大利亚|澳洲|sydney|australia|\bsyd\b/i, geo: { code: 'SYD', city: 'Sydney', cityZh: '悉尼', country: 'AU', coords: [151.21, -33.87] } },
  { country: 'NZ', pattern: /奥克兰|新西兰|auckland|new\s*zealand|\bakl\b/i, geo: { code: 'AKL', city: 'Auckland', cityZh: '奥克兰', country: 'NZ', coords: [174.76, -36.85] } },
  // Mainland China
  { country: 'CN', pattern: /上海|杭州|南京|苏州|shanghai|hangzhou|nanjing|\bsha\b|\bpvg\b|\bhgh\b/i, geo: { code: 'SHA', city: 'Shanghai', cityZh: '上海', country: 'CN', coords: [121.47, 31.23] } },
  { country: 'CN', pattern: /北京|天津|青岛|beijing|tianjin|\bbjs\b|\bpek\b/i, geo: { code: 'BJS', city: 'Beijing', cityZh: '北京', country: 'CN', coords: [116.4, 39.9] } },
  { country: 'CN', pattern: /成都|重庆|西安|chengdu|chongqing|\bctu\b|\bckg\b/i, geo: { code: 'CTU', city: 'Chengdu', cityZh: '成都', country: 'CN', coords: [104.07, 30.66] } },
  { country: 'CN', pattern: /深圳|广州|广东|东莞|珠海|佛山|shenzhen|guangzhou|\bszx\b|\bcan\b/i, geo: { code: 'SZX', city: 'Shenzhen', cityZh: '深圳', country: 'CN', coords: [114.06, 22.54] } },
]

const COUNTRY_FALLBACK: Record<string, GeoLocation> = {
  // Americas
  US: { code: 'LAX', city: 'Los Angeles', cityZh: '美西', country: 'US', coords: [-118.24, 34.05] },
  CA: { code: 'YVR', city: 'Vancouver', cityZh: '温哥华', country: 'CA', coords: [-123.12, 49.28] },
  MX: { code: 'MEX', city: 'Mexico City', cityZh: '墨西哥城', country: 'MX', coords: [-99.13, 19.43] },
  BR: { code: 'GRU', city: 'Sao Paulo', cityZh: '圣保罗', country: 'BR', coords: [-46.63, -23.55] },
  CL: { code: 'SCL', city: 'Santiago', cityZh: '圣地亚哥', country: 'CL', coords: [-70.67, -33.45] },
  AR: { code: 'EZE', city: 'Buenos Aires', cityZh: '布宜诺斯艾利斯', country: 'AR', coords: [-58.38, -34.6] },
  CO: { code: 'BOG', city: 'Bogota', cityZh: '波哥大', country: 'CO', coords: [-74.07, 4.71] },
  PE: { code: 'LIM', city: 'Lima', cityZh: '利马', country: 'PE', coords: [-77.04, -12.05] },
  PA: { code: 'PTY', city: 'Panama City', cityZh: '巴拿马', country: 'PA', coords: [-79.52, 8.98] },
  // Europe
  GB: { code: 'LON', city: 'London', cityZh: '伦敦', country: 'GB', coords: [-0.13, 51.51] },
  UK: { code: 'LON', city: 'London', cityZh: '伦敦', country: 'GB', coords: [-0.13, 51.51] },
  IE: { code: 'DUB', city: 'Dublin', cityZh: '都柏林', country: 'IE', coords: [-6.26, 53.35] },
  DE: { code: 'FRA', city: 'Frankfurt', cityZh: '法兰克福', country: 'DE', coords: [8.68, 50.11] },
  NL: { code: 'AMS', city: 'Amsterdam', cityZh: '阿姆斯特丹', country: 'NL', coords: [4.9, 52.37] },
  FR: { code: 'PAR', city: 'Paris', cityZh: '巴黎', country: 'FR', coords: [2.35, 48.86] },
  BE: { code: 'BRU', city: 'Brussels', cityZh: '布鲁塞尔', country: 'BE', coords: [4.35, 50.85] },
  LU: { code: 'LUX', city: 'Luxembourg', cityZh: '卢森堡', country: 'LU', coords: [6.13, 49.61] },
  CH: { code: 'ZRH', city: 'Zurich', cityZh: '苏黎世', country: 'CH', coords: [8.54, 47.37] },
  AT: { code: 'VIE', city: 'Vienna', cityZh: '维也纳', country: 'AT', coords: [16.37, 48.21] },
  IT: { code: 'MIL', city: 'Milan', cityZh: '米兰', country: 'IT', coords: [9.19, 45.46] },
  ES: { code: 'MAD', city: 'Madrid', cityZh: '马德里', country: 'ES', coords: [-3.7, 40.42] },
  PT: { code: 'LIS', city: 'Lisbon', cityZh: '里斯本', country: 'PT', coords: [-9.14, 38.72] },
  SE: { code: 'STO', city: 'Stockholm', cityZh: '斯德哥尔摩', country: 'SE', coords: [18.07, 59.33] },
  FI: { code: 'HEL', city: 'Helsinki', cityZh: '赫尔辛基', country: 'FI', coords: [24.94, 60.17] },
  NO: { code: 'OSL', city: 'Oslo', cityZh: '奥斯陆', country: 'NO', coords: [10.75, 59.91] },
  DK: { code: 'CPH', city: 'Copenhagen', cityZh: '哥本哈根', country: 'DK', coords: [12.57, 55.68] },
  IS: { code: 'KEF', city: 'Reykjavik', cityZh: '雷克雅未克', country: 'IS', coords: [-21.94, 64.15] },
  PL: { code: 'WAW', city: 'Warsaw', cityZh: '华沙', country: 'PL', coords: [21.01, 52.23] },
  CZ: { code: 'PRG', city: 'Prague', cityZh: '布拉格', country: 'CZ', coords: [14.44, 50.08] },
  HU: { code: 'BUD', city: 'Budapest', cityZh: '布达佩斯', country: 'HU', coords: [19.04, 47.5] },
  SK: { code: 'BTS', city: 'Bratislava', cityZh: '布拉迪斯拉发', country: 'SK', coords: [17.11, 48.15] },
  RO: { code: 'OTP', city: 'Bucharest', cityZh: '布加勒斯特', country: 'RO', coords: [26.1, 44.43] },
  BG: { code: 'SOF', city: 'Sofia', cityZh: '索非亚', country: 'BG', coords: [23.32, 42.7] },
  GR: { code: 'ATH', city: 'Athens', cityZh: '雅典', country: 'GR', coords: [23.73, 37.98] },
  HR: { code: 'ZAG', city: 'Zagreb', cityZh: '萨格勒布', country: 'HR', coords: [15.98, 45.82] },
  RS: { code: 'BEG', city: 'Belgrade', cityZh: '贝尔格莱德', country: 'RS', coords: [20.46, 44.82] },
  UA: { code: 'IEV', city: 'Kyiv', cityZh: '基辅', country: 'UA', coords: [30.52, 50.45] },
  EE: { code: 'TLL', city: 'Tallinn', cityZh: '塔林', country: 'EE', coords: [24.75, 59.44] },
  LV: { code: 'RIX', city: 'Riga', cityZh: '里加', country: 'LV', coords: [24.11, 56.95] },
  LT: { code: 'VNO', city: 'Vilnius', cityZh: '维尔纽斯', country: 'LT', coords: [25.28, 54.69] },
  MD: { code: 'KIV', city: 'Chisinau', cityZh: '基希讷乌', country: 'MD', coords: [28.86, 47.01] },
  CY: { code: 'LCA', city: 'Nicosia', cityZh: '塞浦路斯', country: 'CY', coords: [33.38, 35.19] },
  TR: { code: 'IST', city: 'Istanbul', cityZh: '伊斯坦布尔', country: 'TR', coords: [28.98, 41.01] },
  RU: { code: 'MOW', city: 'Moscow', cityZh: '莫斯科', country: 'RU', coords: [37.62, 55.76] },
  // Middle East & Africa
  AE: { code: 'DXB', city: 'Dubai', cityZh: '迪拜', country: 'AE', coords: [55.27, 25.2] },
  BH: { code: 'BAH', city: 'Bahrain', cityZh: '巴林', country: 'BH', coords: [50.56, 26.23] },
  SA: { code: 'RUH', city: 'Riyadh', cityZh: '利雅得', country: 'SA', coords: [46.68, 24.71] },
  QA: { code: 'DOH', city: 'Doha', cityZh: '多哈', country: 'QA', coords: [51.53, 25.29] },
  OM: { code: 'MCT', city: 'Muscat', cityZh: '马斯喀特', country: 'OM', coords: [58.38, 23.59] },
  IL: { code: 'TLV', city: 'Tel Aviv', cityZh: '特拉维夫', country: 'IL', coords: [34.78, 32.09] },
  EG: { code: 'CAI', city: 'Cairo', cityZh: '开罗', country: 'EG', coords: [31.24, 30.04] },
  MA: { code: 'CMN', city: 'Casablanca', cityZh: '卡萨布兰卡', country: 'MA', coords: [-7.59, 33.57] },
  ZA: { code: 'JNB', city: 'Johannesburg', cityZh: '约翰内斯堡', country: 'ZA', coords: [28.05, -26.2] },
  NG: { code: 'LOS', city: 'Lagos', cityZh: '拉各斯', country: 'NG', coords: [3.38, 6.52] },
  KE: { code: 'NBO', city: 'Nairobi', cityZh: '内罗毕', country: 'KE', coords: [36.82, -1.29] },
  // Asia & Oceania
  HK: { code: 'HKG', city: 'Hong Kong', cityZh: '香港', country: 'HK', coords: [114.17, 22.32] },
  MO: { code: 'MFM', city: 'Macau', cityZh: '澳门', country: 'MO', coords: [113.54, 22.19] },
  TW: { code: 'TPE', city: 'Taipei', cityZh: '台北', country: 'TW', coords: [121.56, 25.03] },
  JP: { code: 'TYO', city: 'Tokyo', cityZh: '东京', country: 'JP', coords: [139.69, 35.69] },
  KR: { code: 'ICN', city: 'Seoul', cityZh: '首尔', country: 'KR', coords: [126.98, 37.57] },
  CN: { code: 'SZX', city: 'Shenzhen', cityZh: '大陆', country: 'CN', coords: [114.06, 22.54] },
  SG: { code: 'SIN', city: 'Singapore', cityZh: '新加坡', country: 'SG', coords: [103.82, 1.35] },
  MY: { code: 'KUL', city: 'Kuala Lumpur', cityZh: '吉隆坡', country: 'MY', coords: [101.69, 3.14] },
  TH: { code: 'BKK', city: 'Bangkok', cityZh: '曼谷', country: 'TH', coords: [100.5, 13.76] },
  VN: { code: 'SGN', city: 'Ho Chi Minh', cityZh: '胡志明市', country: 'VN', coords: [106.66, 10.82] },
  PH: { code: 'MNL', city: 'Manila', cityZh: '马尼拉', country: 'PH', coords: [120.98, 14.6] },
  ID: { code: 'CGK', city: 'Jakarta', cityZh: '雅加达', country: 'ID', coords: [106.85, -6.21] },
  KH: { code: 'PNH', city: 'Phnom Penh', cityZh: '金边', country: 'KH', coords: [104.92, 11.56] },
  IN: { code: 'BOM', city: 'Mumbai', cityZh: '孟买', country: 'IN', coords: [72.88, 19.08] },
  PK: { code: 'KHI', city: 'Karachi', cityZh: '卡拉奇', country: 'PK', coords: [67.01, 24.86] },
  BD: { code: 'DAC', city: 'Dhaka', cityZh: '达卡', country: 'BD', coords: [90.41, 23.81] },
  KZ: { code: 'ALA', city: 'Almaty', cityZh: '阿拉木图', country: 'KZ', coords: [76.95, 43.24] },
  AU: { code: 'SYD', city: 'Sydney', cityZh: '悉尼', country: 'AU', coords: [151.21, -33.87] },
  NZ: { code: 'AKL', city: 'Auckland', cityZh: '奥克兰', country: 'NZ', coords: [174.76, -36.85] },
}

/**
 * Compute optimal initial globe/camera center [lon, lat] for any worldwide server fleet
 * using circular longitude mean (antimeridian-safe) weighted by hub density.
 */
export function computeFleetDefaultCenter(hubs: readonly BackboneHub[]): [number, number] {
  const realHubs = hubs.filter((h) => h.stations.some((s) => !s.virtual))
  const pool = realHubs.length > 0 ? realHubs : hubs
  if (pool.length === 0) return [168, 30]

  let sinSum = 0
  let cosSum = 0
  let latSum = 0
  let weightSum = 0
  for (const h of pool) {
    const w = Math.sqrt(Math.max(1, h.realCount))
    const rad = (h.coords[0] * Math.PI) / 180
    sinSum += Math.sin(rad) * w
    cosSum += Math.cos(rad) * w
    latSum += h.coords[1] * w
    weightSum += w
  }
  if (weightSum <= 0) return [168, 30]
  // If vectors nearly cancel (perfectly antipodal balanced fleet), center on the hub with most nodes
  const mag = Math.hypot(sinSum, cosSum) / weightSum
  let lon: number
  if (mag < 0.08) {
    const top = [...pool].sort((a, b) => b.realCount - a.realCount)[0]
    lon = top.coords[0]
  } else {
    lon = (Math.atan2(sinSum, cosSum) * 180) / Math.PI
  }
  const lat = Math.max(-42, Math.min(52, latSum / weightSum))
  return [Math.round(lon * 10) / 10, Math.round(lat * 10) / 10]
}

/** Detect whether the fleet has Mainland China / CN-optimized access context. */
export function isChinaCentricFleet(stations: readonly BackboneStation[], chains: readonly ForwardChainData[]): boolean {
  const real = stations.filter((s) => !s.virtual)
  if (real.length === 0) return false
  if (real.some((s) => ['CN', 'HK', 'TW', 'MO'].includes(s.country))) return true
  if (real.some((s) => /cn2|gia|9929|10099|cmin2|cmi|4837|163|iepl|iplc|回国|三网/i.test(`${s.name} ${s.returnRouteSummary || ''}`))) {
    return true
  }
  if (real.some((s) => (s.server?.ping || []).some((p) => /电信|联通|移动|telecom|unicom|mobile|内地/i.test(`${p.label} ${p.isp || ''}`)))) {
    return true
  }
  if (chains.length > 0 && real.some((s) => ['JP', 'SG', 'KR'].includes(s.country))) return true
  return false
}

export function resolveServerGeo(server: Pick<ProbeServer, 'name' | 'region' | 'region_country' | 'region_name' | 'region_city' | 'provider_name' | 'geo_override'>): GeoLocation {
  const cc = (server.region_country || globeCountryCode(server.region || '') || '').toUpperCase()
  // monitor 主题：站长在主题设置里写了经纬度时直接使用
  if (server.geo_override) {
    const label = server.geo_override.city || server.region_city || server.name || 'Edge'
    return { code: (label.replace(/[^A-Za-z]/g, '').slice(0, 3) || cc || 'NET').toUpperCase(), city: label, cityZh: label, country: cc || 'XX', coords: server.geo_override.coords }
  }
  const combined = `${server.region_city || ''} ${server.region_name || ''} ${server.name || ''} ${server.region || ''} ${server.provider_name || ''}`

  // Pass 1: When region_country is known, match ONLY within that country first so cross-country keywords in custom node names never misplace a server.
  if (cc) {
    for (const matcher of CITY_MATCHERS) {
      if (matcher.country === cc && matcher.pattern.test(combined)) return matcher.geo
    }
    if (COUNTRY_FALLBACK[cc]) return COUNTRY_FALLBACK[cc]
  }

  // Pass 2: Fallback when no region_country is provided (e.g. virtual/inferred endpoints)
  for (const matcher of CITY_MATCHERS) {
    if (matcher.pattern.test(combined)) return matcher.geo
  }
  return { code: cc || 'NET', city: server.region_city || server.region_name || 'Edge', cityZh: server.region_city || server.region_name || '节点', country: cc || 'XX', coords: [114.17, 22.32] }
}

export function compactStationName(name: string): string {
  const cleaned = name
    .replace(/^[\p{Regional_Indicator}\u{1F300}-\u{1FAFF}\uFE0F\s]+/gu, '')
    .replace(/\s*[|｜·]\s*/g, ' · ')
    .trim()
  return cleaned.length > 26 ? `${cleaned.slice(0, 25).trim()}…` : cleaned || name
}

export function greatCircleKm(from: [number, number], to: [number, number]): number {
  const km = geoDistance(from, to) * EARTH_RADIUS_KM
  return Number.isFinite(km) ? km : 0
}

export function opticalVelocity(distanceKm: number, latencyMs: number): { velocityKmS: number; percentC: number } {
  const effectiveKm = Math.max(distanceKm, 18)
  const oneWaySec = Math.max(latencyMs / 1000, 0.0005)
  // Real single-mode fiber refractive index n ≈ 1.47 -> theoretical max ~204k km/s (~68% c).
  const raw = effectiveKm / oneWaySec
  const velocityKmS = Math.min(raw, 204000)
  const percentC = (velocityKmS / SPEED_OF_LIGHT_KM_S) * 100
  return {
    velocityKmS: Math.round(velocityKmS),
    percentC: Math.round(percentC * 10) / 10,
  }
}

/** Generate ocean-aware realistic subsea / terrestrial corridor waypoints. */
function buildCorridorWaypoints(a: [number, number], b: [number, number]): { waypoints: [number, number][]; kind: 'subsea' | 'terrestrial' } {
  const km = greatCircleKm(a, b)
  const waypoints = buildRealisticCorridorWaypoints(a, b)
  if (km < 160) {
    return { waypoints, kind: 'terrestrial' }
  }
  const ra = classifyMacroRegion(a)
  const rb = classifyMacroRegion(b)
  if ((ra === 'north-america' && rb === 'north-america') || (ra === 'europe' && rb === 'europe' && km < 2400)) {
    return { waypoints, kind: 'terrestrial' }
  }
  return { waypoints, kind: km > 350 ? 'subsea' : 'terrestrial' }
}

function segmentLabel(from: BackboneStation, to: BackboneStation, chainName?: string): string {
  const routes = `${from.returnRouteSummary || ''} ${to.returnRouteSummary || ''} ${chainName || ''}`
  const pair = `${from.code}→${to.code}`
  if (from.code === to.code) return `Metro Ring · ${from.city}`
  if (from.country === 'US' && to.country === 'US') {
    return `US Backbone (${pair})`
  }
  if (from.country === 'CN' && to.country === 'HK') return `Greater Bay Fiber (${pair})`
  if (from.country === 'HK' && to.country === 'TW') return /IEPL|MK/i.test(routes) ? `HK–TW IEPL/MK (${pair})` : `South China Sea (${pair})`
  if (/CN2\s*GIA|CTGGIA/i.test(routes)) return `CN2 GIA Subsea (${pair})`
  if (/9929|CUII/i.test(routes)) return `CUII 9929 Subsea (${pair})`
  if (/CMIN2/i.test(routes)) return `CMIN2 Subsea (${pair})`
  if (/IEPL|IPLC|\bMK\b/i.test(routes)) return `IEPL/MK Express (${pair})`
  if ((from.country === 'HK' || from.country === 'TW' || from.country === 'CN') && to.country === 'JP') return `East China Sea · SJC2 (${pair})`
  if (from.country === 'HK' && to.country === 'SG') return `South China Sea · SMW5 (${pair})`

  const ra = classifyMacroRegion(from.baseCoords)
  const rb = classifyMacroRegion(to.baseCoords)
  const pairHas = (r1: string, r2: string) => (ra === r1 && rb === r2) || (ra === r2 && rb === r1)
  if (pairHas('europe', 'north-america')) return `Trans-Atlantic Subsea (${pair})`
  if (pairHas('europe', 'south-america')) return `South Atlantic · EllaLink (${pair})`
  if (pairHas('east-asia', 'north-america') || pairHas('oceania', 'north-america')) return `Trans-Pacific Subsea (${pair})`
  if (pairHas('east-asia', 'europe') || pairHas('south-asia', 'europe')) return `Eurasia / Suez Subsea (${pair})`
  if (pairHas('europe', 'africa') || pairHas('europe', 'mea')) return `EMEA Subsea (${pair})`
  if (pairHas('north-america', 'south-america')) return `Pan-American Subsea (${pair})`
  if (ra === 'europe' && rb === 'europe') return `Pan-European Core (${pair})`
  if (pairHas('oceania', 'east-asia')) return `APAC Subsea (${pair})`
  const km = greatCircleKm(from.baseCoords, to.baseCoords)
  return km > 4000 ? `Intercontinental Fiber (${pair})` : km > 350 ? `Regional Subsea (${pair})` : `Metro Fiber (${pair})`
}

function summarizeReturnRoutes(server: ProbeServer): string | undefined {
  if (!server.return_routes?.length) return undefined
  const types = [...new Set(server.return_routes.map((r) => r.route_type).filter(Boolean))]
  return types.length ? types.slice(0, 3).join(' / ') : undefined
}

function pickRepresentativePing(server: ProbeServer): number | undefined {
  if (!server.ping?.length) return undefined
  const valid = server.ping.map((p) => p.current_ms).filter((ms) => Number.isFinite(ms) && ms > 0)
  if (!valid.length) return undefined
  return Math.round(valid.reduce((a, b) => a + b, 0) / valid.length * 10) / 10
}

/** Spread co-located servers gently around their city hub so each node stays clickable & visible. */
function spreadCoLocatedStations(stations: BackboneStation[]): void {
  const byHub = new Map<string, BackboneStation[]>()
  for (const station of stations) {
    const key = `${station.baseCoords[0].toFixed(2)},${station.baseCoords[1].toFixed(2)}`
    const list = byHub.get(key) ?? []
    list.push(station)
    byHub.set(key, list)
  }
  for (const list of byHub.values()) {
    if (list.length <= 1) continue
    // Keep ring tight (radius 1.0–2.4 deg) so stations cluster near the actual city without colliding.
    list.forEach((station, idx) => {
      const ring = Math.floor(idx / 6)
      const slot = idx % 6
      const totalInRing = Math.min(6, list.length - ring * 6)
      const angle = (slot / totalInRing) * Math.PI * 2 + ring * 0.55 - Math.PI / 4
      const radius = 0.85 + ring * 0.95
      station.coords = [
        station.baseCoords[0] + Math.cos(angle) * radius * 1.15,
        station.baseCoords[1] + Math.sin(angle) * radius * 0.85,
      ]
    })
  }
}

export function buildBackboneGraph(payload: ProbePayload): BackboneGraph {
  const rawServers = payload.servers || []
  const chains = enrichForwardChains(payload.forward || [], rawServers)

  const stations: BackboneStation[] = []
  const stationMap = new Map<string, BackboneStation>()
  const byServerName = new Map<string, BackboneStation>()

  rawServers.forEach((server, index) => {
    const name = server.name?.trim() || `Node-${index + 1}`
    const geo = resolveServerGeo(server)
    const id = `srv:${index}`
    const memPct = server.mem_total && server.mem_total > 0 && server.mem_used !== undefined
      ? Math.round((server.mem_used / server.mem_total) * 1000) / 10
      : undefined
    const station: BackboneStation = {
      id,
      serverIndex: index,
      name,
      shortName: compactStationName(name),
      code: geo.code,
      city: geo.city,
      cityZh: geo.cityZh,
      country: geo.country,
      coords: [...geo.coords],
      baseCoords: [...geo.coords],
      category: classifyServer(server),
      online: !!server.online,
      virtual: false,
      uploadSpeed: server.upload_speed ?? 0,
      downloadSpeed: server.download_speed ?? 0,
      cpuPct: server.cpu_pct,
      memPct,
      pingMs: pickRepresentativePing(server),
      providerName: server.provider_name,
      returnRouteSummary: summarizeReturnRoutes(server),
      server,
    }
    stations.push(station)
    stationMap.set(id, station)
    if (!byServerName.has(name)) byServerName.set(name, station)
  })

  // Helper to ensure an external/unmonitored endpoint referenced by a forward chain still exists as a station.
  const ensureStationByName = (name: string): BackboneStation => {
    const existing = byServerName.get(name)
    if (existing) return existing
    // Fuzzy match against existing server names
    const lower = name.toLowerCase()
    for (const s of stations) {
      if (s.name.toLowerCase().includes(lower) || lower.includes(s.name.toLowerCase())) {
        return s
      }
    }
    const geo = resolveServerGeo({ name })
    const id = `ext:${name}`
    const virtualStation: BackboneStation = {
      id,
      serverIndex: null,
      name,
      shortName: compactStationName(name),
      code: geo.code,
      city: geo.city,
      cityZh: geo.cityZh,
      country: geo.country,
      coords: [...geo.coords],
      baseCoords: [...geo.coords],
      category: classifyServer({ name, online: true }),
      online: true,
      virtual: true,
      uploadSpeed: 0,
      downloadSpeed: 0,
    }
    stations.push(virtualStation)
    stationMap.set(id, virtualStation)
    byServerName.set(name, virtualStation)
    return virtualStation
  }

  const chinaCentric = isChinaCentricFleet(stations, chains)

  // Only inject a Mainland China virtual anchor when the fleet actually serves CN/APAC-optimized corridors.
  // Purely European / American / Global non-CN fleets use their own real hubs directly without a fake Shenzhen node.
  let cnOrigin = stations.find((s) => s.country === 'CN' && s.online) || stations.find((s) => s.country === 'CN')
  if (!cnOrigin && chinaCentric && stations.length > 0) {
    cnOrigin = {
      id: 'anchor:cn-szx',
      serverIndex: null,
      name: '中国大陆 · 华南入口 (SZX)',
      shortName: '中国大陆 · SZX',
      code: 'SZX',
      city: 'Shenzhen',
      cityZh: '深圳',
      country: 'CN',
      coords: [114.06, 22.54],
      baseCoords: [114.06, 22.54],
      category: 'infra',
      online: true,
      virtual: true,
      uploadSpeed: 0,
      downloadSpeed: 0,
    }
    stations.push(cnOrigin)
    stationMap.set(cnOrigin.id, cnOrigin)
  }

  const fibers: BackboneFiber[] = []
  const fiberMap = new Map<string, BackboneFiber>()
  const pairFiberMap = new Map<string, BackboneFiber>()

  const upsertFiber = (
    from: BackboneStation,
    to: BackboneStation,
    opts: { latencyMs: number; measured?: boolean; healthy: boolean; lossPct: number; chainName?: string; ambient?: boolean },
  ): BackboneFiber => {
    const key = `${from.id}>>>${to.id}`
    const existing = pairFiberMap.get(key)
    if (existing) {
      if (opts.chainName && !existing.chainNames.includes(opts.chainName)) {
        existing.chainNames.push(opts.chainName)
        existing.strands = Math.min(5, existing.chainNames.length + 1)
      }
      if (!opts.ambient && existing.kind === 'ambient') {
        const corridor = buildCorridorWaypoints(from.baseCoords, to.baseCoords)
        existing.kind = corridor.kind
      }
      if (opts.measured) {
        existing.measured = true
      }
      if (opts.latencyMs > 0 && (existing.latencyMs <= 0 || opts.latencyMs < existing.latencyMs)) {
        existing.latencyMs = Math.round(opts.latencyMs * 10) / 10
      }
      existing.healthy = existing.healthy || opts.healthy
      return existing
    }

    const distanceKm = Math.round(greatCircleKm(from.baseCoords, to.baseCoords))
    const corridor = buildCorridorWaypoints(from.baseCoords, to.baseCoords)
    const fallbackMs = Math.max(1, Math.round((distanceKm / 120) * 10) / 10)
    const latencyMs = opts.latencyMs > 0 ? Math.round(opts.latencyMs * 10) / 10 : fallbackMs
    const id = `fib:${fibers.length + 1}`
    const fiber: BackboneFiber = {
      id,
      label: segmentLabel(from, to, opts.chainName),
      fromId: from.id,
      toId: to.id,
      latencyMs,
      measured: Boolean(opts.measured && opts.latencyMs > 0),
      distanceKm,
      kind: opts.ambient ? 'ambient' : corridor.kind,
      healthy: opts.healthy && from.online && to.online,
      lossPct: opts.lossPct,
      chainNames: opts.chainName ? [opts.chainName] : [],
      waypoints: corridor.waypoints,
      strands: opts.ambient ? 1 : 2,
    }
    fibers.push(fiber)
    fiberMap.set(id, fiber)
    pairFiberMap.set(key, fiber)
    return fiber
  }

  const presets: BackboneRoutePreset[] = []

  // 1. Build real fibers from controller forward chains
  chains.forEach((chain: ForwardChainData, cIdx: number) => {
    const groups = chain.groups || []
    const hopIds: string[] = []
    let firstStation: BackboneStation | null = null
    let lastStation: BackboneStation | null = null

    for (let g = 0; g < groups.length - 1; g++) {
      const curGroup = groups[g]
      const nextGroup = groups[g + 1]
      for (const srcEntry of curGroup.servers || []) {
        const from = ensureStationByName(srcEntry.name)
        if (!firstStation) firstStation = from
        for (const dstEntry of nextGroup.servers || []) {
          const to = ensureStationByName(dstEntry.name)
          lastStation = to
          const ms = srcEntry.to_next_ms > 0 ? srcEntry.to_next_ms : (curGroup.to_next_ms || 0)
          const fiber = upsertFiber(from, to, {
            latencyMs: ms,
            measured: ms > 0,
            healthy: srcEntry.healthy !== false,
            lossPct: chain.loss_pct ?? 0,
            chainName: chain.name,
          })
          if (!hopIds.includes(fiber.id)) hopIds.push(fiber.id)
        }
      }
    }

    // Connect CN anchor to overseas relay entry so user sees full China -> Relay -> Landing route
    if (cnOrigin && firstStation && firstStation.id !== cnOrigin.id && firstStation.country !== 'CN') {
      const hasRealPing = firstStation.pingMs !== undefined && firstStation.pingMs > 0
      const entryPing = firstStation.pingMs ?? (firstStation.country === 'HK' ? 14 : firstStation.country === 'TW' ? 38 : firstStation.country === 'JP' ? 52 : 138)
      const accessFiber = upsertFiber(cnOrigin, firstStation, {
        latencyMs: entryPing,
        measured: hasRealPing,
        healthy: firstStation.online,
        lossPct: 0,
        chainName: chain.name,
      })
      hopIds.unshift(accessFiber.id)
      firstStation = cnOrigin
    }

    if (firstStation && lastStation && firstStation.id !== lastStation.id) {
      presets.push({
        id: `chain:${cIdx}`,
        label: chain.name || `${firstStation.code} → ${lastStation.code}`,
        fromId: firstStation.id,
        toId: lastStation.id,
        chainName: chain.name,
        preferredHopIds: hopIds,
        e2eMs: chain.end_to_end_ms,
        lossPct: chain.loss_pct,
      })
    }
  })

  // 2. Connect Mainland / HK gateways to every real relay & landing server so every station participates in routing & failover!
  const relays = stations.filter((s) => !s.virtual && s.category === 'relay')
  const landings = stations.filter((s) => !s.virtual && (s.category === 'residential' || s.category === 'landing'))
  const hkStations = stations.filter((s) => s.country === 'HK')
  const usRelays = relays.filter((s) => s.country === 'US')
  const usLandings = landings.filter((s) => s.country === 'US')

  if (cnOrigin) {
    for (const relay of relays) {
      if (relay.id === cnOrigin.id) continue
      const hasRealPing = relay.pingMs !== undefined && relay.pingMs > 0
      const ms = relay.pingMs ?? (relay.country === 'HK' ? 14 : relay.country === 'US' ? 142 : 48)
      upsertFiber(cnOrigin, relay, { latencyMs: ms, measured: hasRealPing, healthy: relay.online, lossPct: 0 })
    }
    for (const hk of hkStations) {
      if (hk.id === cnOrigin.id) continue
      const hasRealPing = hk.pingMs !== undefined && hk.pingMs > 0
      upsertFiber(cnOrigin, hk, { latencyMs: hk.pingMs ?? 15, measured: hasRealPing, healthy: hk.online, lossPct: 0 })
    }
  }

  // US relays <-> US residential/landing (so cutting one US relay fails over cleanly to another US relay!)
  for (const relay of usRelays) {
    for (const land of usLandings) {
      if (relay.id === land.id) continue
      const km = greatCircleKm(relay.baseCoords, land.baseCoords)
      const ms = km < 80 ? 2.4 : Math.max(4, Math.round((km / 105) * 10) / 10)
      upsertFiber(relay, land, { latencyMs: ms, healthy: relay.online && land.online, lossPct: 0 })
    }
  }

  // HK direct -> overseas landings (fallback route when US relays are all cut!)
  const hkPrimary = hkStations.find((s) => s.online) || hkStations[0]
  if (hkPrimary) {
    for (const target of [...landings, ...relays]) {
      if (target.id === hkPrimary.id || target.country === 'CN') continue
      const km = greatCircleKm(hkPrimary.baseCoords, target.baseCoords)
      const estMs = Math.max(8, Math.round((km / 74) * 10) / 10)
      upsertFiber(hkPrimary, target, {
        latencyMs: estMs,
        healthy: hkPrimary.online && target.online,
        lossPct: 0,
        ambient: !usLandings.includes(target) && target.country !== 'TW' && target.country !== 'JP',
      })
    }
  }

  // Global multi-continent optical mesh for realistic failover & visual backbone density across ANY region worldwide
  const hubReps = new Map<string, BackboneStation>()
  for (const s of stations) {
    if (!hubReps.has(s.code) || (s.online && !hubReps.get(s.code)!.online)) {
      hubReps.set(s.code, s)
    }
  }
  const meshPairs: Array<[string, string]> = [
    // East Asia & Trans-Pacific
    ['SZX', 'HKG'], ['SZX', 'TYO'], ['SZX', 'LAX'],
    ['HKG', 'TPE'], ['TPE', 'TYO'], ['HKG', 'TYO'], ['HKG', 'SIN'], ['SIN', 'TYO'],
    ['ICN', 'TYO'], ['ICN', 'HKG'], ['TYO', 'OSA'], ['HKG', 'MNL'], ['HKG', 'SGN'],
    ['SIN', 'KUL'], ['SIN', 'BKK'], ['SIN', 'CGK'],
    ['TYO', 'SEA'], ['TYO', 'LAX'], ['TPE', 'LAX'], ['SIN', 'LAX'],
    // Oceania
    ['SIN', 'SYD'], ['SIN', 'MEL'], ['SIN', 'PER'], ['TYO', 'SYD'], ['SYD', 'MEL'], ['SYD', 'AKL'], ['SYD', 'LAX'],
    // Americas
    ['YVR', 'SEA'], ['SEA', 'SJC'], ['SJC', 'LAX'], ['SEA', 'LAX'], ['LAX', 'DAL'],
    ['DAL', 'ORD'], ['ORD', 'NYC'], ['ORD', 'YYZ'], ['YYZ', 'YUL'], ['NYC', 'EWR'],
    ['EWR', 'MIA'], ['NYC', 'MIA'], ['DAL', 'MIA'], ['MIA', 'BOG'], ['MIA', 'GRU'],
    ['GRU', 'EZE'], ['GRU', 'SCL'], ['LAX', 'SCL'],
    // Trans-Atlantic
    ['NYC', 'LON'], ['EWR', 'LON'], ['NYC', 'AMS'], ['NYC', 'FRA'], ['EWR', 'PAR'], ['EWR', 'RBX'],
    ['YYZ', 'LON'], ['YUL', 'PAR'], ['MIA', 'LIS'], ['MIA', 'MAD'], ['LIS', 'GRU'],
    // Pan-European Core
    ['DUB', 'LON'], ['LON', 'AMS'], ['LON', 'PAR'], ['LON', 'RBX'], ['LON', 'FRA'],
    ['AMS', 'FRA'], ['AMS', 'BRU'], ['BRU', 'RBX'], ['RBX', 'PAR'], ['RBX', 'FRA'],
    ['PAR', 'FRA'], ['PAR', 'MRS'], ['PAR', 'MAD'], ['MAD', 'LIS'], ['MRS', 'MIL'],
    ['FRA', 'NUE'], ['FRA', 'BER'], ['FRA', 'ZRH'], ['FRA', 'MIL'], ['FRA', 'VIE'],
    ['FRA', 'PRG'], ['FRA', 'WAW'], ['FRA', 'CPH'], ['CPH', 'STO'], ['STO', 'HEL'],
    ['HEL', 'WAW'], ['VIE', 'OTP'], ['OTP', 'IST'], ['FRA', 'IST'], ['WAW', 'MOW'],
    // Eurasia, Middle East, South Asia & Africa
    ['MRS', 'CAI'], ['IST', 'CAI'], ['CAI', 'DXB'], ['IST', 'DXB'], ['FRA', 'DXB'],
    ['DXB', 'BOM'], ['BOM', 'MAA'], ['BOM', 'SIN'], ['MAA', 'SIN'], ['DXB', 'SIN'],
    ['DXB', 'JNB'], ['LON', 'CPT'], ['JNB', 'CPT'], ['MRS', 'LOS'], ['DXB', 'NBO'],
  ]
  for (const [c1, c2] of meshPairs) {
    const s1 = hubReps.get(c1)
    const s2 = hubReps.get(c2)
    if (!s1 || !s2 || s1.id === s2.id) continue
    const km = greatCircleKm(s1.baseCoords, s2.baseCoords)
    const estMs = Math.max(4, Math.round((km / 92) * 10) / 10)
    upsertFiber(s1, s2, { latencyMs: estMs, healthy: s1.online && s2.online, lossPct: 0, ambient: true })
  }

  // Zero-island guarantee: ensure every real regional hub connects to its nearest 1–2 real hubs so servers anywhere on Earth participate in routing & failover!
  const connectedIds = new Set<string>()
  for (const f of fibers) {
    connectedIds.add(f.fromId)
    connectedIds.add(f.toId)
  }
  const realHubReps = [...hubReps.values()].filter((s) => !s.virtual)
  if (realHubReps.length >= 2) {
    for (const rep of realHubReps) {
      if (connectedIds.has(rep.id)) continue
      const nearest = realHubReps
        .filter((other) => other.id !== rep.id)
        .sort((a, b) => greatCircleKm(rep.baseCoords, a.baseCoords) - greatCircleKm(rep.baseCoords, b.baseCoords))
        .slice(0, Math.min(2, realHubReps.length - 1))
      for (const peer of nearest) {
        const km = greatCircleKm(rep.baseCoords, peer.baseCoords)
        const estMs = Math.max(4, Math.round((km / 92) * 10) / 10)
        upsertFiber(rep, peer, { latencyMs: estMs, healthy: rep.online && peer.online, lossPct: 0, ambient: true })
        connectedIds.add(rep.id)
        connectedIds.add(peer.id)
      }
    }
  }

  // Compute deep-zoom spread coords for co-located stations, while keeping fiber waypoints anchored cleanly at hub centers!
  spreadCoLocatedStations(stations)

  // Group stations by Regional Hub (IATA code) so macro map renders crisp uncluttered Hubs instead of overlapping dot soup.
  const catOrder: Record<ServerCategoryKey, number> = { relay: 0, residential: 1, landing: 2, infra: 3 }
  const hubGroups = new Map<string, BackboneStation[]>()
  for (const s of stations) {
    const list = hubGroups.get(s.code) ?? []
    list.push(s)
    hubGroups.set(s.code, list)
  }
  const hubs: BackboneHub[] = []
  const hubMap = new Map<string, BackboneHub>()
  for (const [code, members] of hubGroups) {
    members.sort((a, b) => Number(a.virtual) - Number(b.virtual) || catOrder[a.category] - catOrder[b.category] || a.shortName.localeCompare(b.shortName, 'zh-CN'))
    const primary = members[0]
    const realMembers = members.filter((m) => !m.virtual)
    const pings = realMembers.map((m) => m.pingMs).filter((v): v is number => v !== undefined && v > 0)
    const hub: BackboneHub = {
      code,
      city: primary.city,
      cityZh: primary.cityZh,
      country: primary.country,
      coords: [...primary.baseCoords],
      stations: members,
      realCount: realMembers.length || members.length,
      onlineCount: (realMembers.length ? realMembers : members).filter((m) => m.online).length,
      relayCount: realMembers.filter((m) => m.category === 'relay').length,
      landingCount: realMembers.filter((m) => m.category === 'residential' || m.category === 'landing').length,
      bestPingMs: pings.length ? Math.min(...pings) : undefined,
    }
    hubs.push(hub)
    hubMap.set(code, hub)
  }

  // If no forward chains came from controller, synthesize clean default presets from real servers (works worldwide!)
  if (presets.length === 0) {
    const degree = new Map<string, number>()
    for (const f of fibers) {
      degree.set(f.fromId, (degree.get(f.fromId) ?? 0) + 1)
      degree.set(f.toId, (degree.get(f.toId) ?? 0) + 1)
    }
    const defaultOrigin =
      cnOrigin ||
      [...realHubReps].sort((a, b) => (degree.get(b.id) ?? 0) - (degree.get(a.id) ?? 0) || (a.pingMs ?? 999) - (b.pingMs ?? 999))[0]
    if (defaultOrigin) {
      const targetPool = [...landings, ...relays, ...realHubReps].filter((s) => s.id !== defaultOrigin.id)
      const seenTargets = new Set<string>()
      for (const target of targetPool) {
        if (seenTargets.has(target.id)) continue
        seenTargets.add(target.id)
        presets.push({
          id: `auto:${defaultOrigin.id}:${target.id}`,
          label: `${defaultOrigin.code} → ${target.shortName}`,
          fromId: defaultOrigin.id,
          toId: target.id,
          preferredHopIds: [],
        })
        if (presets.length >= 8) break
      }
    }
  }

  // Build preset Outage Scenarios from real fleet topology
  const scenarios = buildOutageScenarios(stations, fibers, stationMap)

  const realStations = stations.filter((s) => !s.virtual)
  const totalUpSpeed = realStations.reduce((sum, s) => sum + (s.uploadSpeed || 0), 0)
  const totalDownSpeed = realStations.reduce((sum, s) => sum + (s.downloadSpeed || 0), 0)
  const subseaCount = fibers.filter((f) => f.kind === 'subsea' || f.kind === 'ambient').length
  const terrestrialCount = fibers.filter((f) => f.kind === 'terrestrial').length

  return {
    stations,
    stationMap,
    hubs,
    hubMap,
    fibers,
    fiberMap,
    presets,
    scenarios,
    chinaCentric,
    totalUpSpeed,
    totalDownSpeed,
    realStationCount: realStations.length,
    onlineStationCount: realStations.filter((s) => s.online).length,
    relayCount: relays.length,
    subseaCount,
    terrestrialCount,
  }
}

function buildOutageScenarios(
  stations: BackboneStation[],
  fibers: BackboneFiber[],
  stationMap: Map<string, BackboneStation>,
): OutageScenario[] {
  const scenarios: OutageScenario[] = []

  const primaryRelay = stations.find((s) => !s.virtual && s.online && s.category === 'relay')
  if (primaryRelay) {
    scenarios.push({
      id: 'scenario:primary-relay',
      label: `主中转节点中断 (${primaryRelay.shortName})`,
      subtitle: '切断主用中转节点，观察流量自动切换至备选中转',
      cutIds: [primaryRelay.id],
    })
  }

  const cn2Relays = stations.filter((s) => /cn2\s*gia|ctggia/i.test(`${s.name} ${s.returnRouteSummary || ''}`))
  if (cn2Relays.length >= 1) {
    scenarios.push({
      id: 'scenario:cn2gia',
      label: 'CN2 GIA 干线抖动',
      subtitle: `模拟 ${cn2Relays.length} 个 CN2 GIA 入口同时离线，绕行 9929 / CMIN2 / 备选直连`,
      cutIds: cn2Relays.map((s) => s.id),
    })
  }

  const ieplFibers = fibers.filter((f) => /IEPL|IPLC|HK–TW/i.test(f.label))
  if (ieplFibers.length > 0) {
    scenarios.push({
      id: 'scenario:iepl',
      label: '跨境专线 / 区域海缆中断',
      subtitle: `切断 ${ieplFibers.length} 条专线光缆段，测试多路径绕行`,
      cutIds: ieplFibers.map((f) => f.id),
    })
  }

  const longHaulFibers = fibers.filter((f) => f.distanceKm >= 4500 && f.kind !== 'ambient')
  const candidateLongHaul = longHaulFibers.length > 0 ? longHaulFibers : fibers.filter((f) => f.distanceKm >= 4500)
  if (candidateLongHaul.length > 0) {
    const isTransAtl = candidateLongHaul.some((f) => /Trans-Atlantic/i.test(f.label))
    const isTransPac = candidateLongHaul.some((f) => /Trans-Pacific/i.test(f.label))
    const isEurasia = candidateLongHaul.some((f) => /Eurasia/i.test(f.label))
    const label =
      isTransPac && !isTransAtl
        ? '跨太平洋主干海缆故障'
        : isTransAtl && !isTransPac
          ? '跨大西洋主干海缆故障'
          : isEurasia && !isTransPac && !isTransAtl
            ? '欧亚 / 印度洋海缆故障'
            : '跨洲主干海缆故障'
    const sampleNames = candidateLongHaul
      .slice(0, 2)
      .map((f) => {
        const a = stationMap.get(f.fromId)?.code
        const b = stationMap.get(f.toId)?.code
        return a && b ? `${a}↔${b}` : f.label
      })
      .join('、')
    scenarios.push({
      id: 'scenario:longhaul',
      label,
      subtitle: `切断 ${candidateLongHaul.length} 条跨洲海缆（${sampleNames}），触发多跳绕行`,
      cutIds: candidateLongHaul.map((f) => f.id),
    })
  }

  if (scenarios.length === 0 && fibers.length > 0) {
    scenarios.push({
      id: 'scenario:primary-cut',
      label: '主干光缆模拟中断',
      subtitle: '切断首条主干链路测试自动绕行',
      cutIds: [fibers[0].id],
    })
  }

  return scenarios
}

function isFiberOperational(fiber: BackboneFiber, cutIds: ReadonlySet<string>, stationMap: Map<string, BackboneStation>, ignoreCuts = false): boolean {
  const from = stationMap.get(fiber.fromId)
  const to = stationMap.get(fiber.toId)
  if (!from || !to) return false
  if (!ignoreCuts) {
    if (cutIds.has(fiber.id) || cutIds.has(fiber.fromId) || cutIds.has(fiber.toId)) return false
  }
  return fiber.healthy && from.online && to.online
}

/** Undirected shortest-path Dijkstra over operational fibers (penalizing ambient fallbacks slightly so real forward links win first). */
function findShortestPath(
  graph: BackboneGraph,
  fromId: string,
  toId: string,
  cutIds: ReadonlySet<string>,
  ignoreCuts = false,
): BackboneFiber[] | null {
  if (fromId === toId) return []
  const adj = new Map<string, Array<{ nextId: string; fiber: BackboneFiber; cost: number }>>()
  for (const fiber of graph.fibers) {
    if (!isFiberOperational(fiber, cutIds, graph.stationMap, ignoreCuts)) continue
    const penalty = fiber.chainNames.length > 0 ? 0 : fiber.kind === 'ambient' ? 40 : 12
    const cost = Math.max(0.5, fiber.latencyMs) + penalty
    const listA = adj.get(fiber.fromId) ?? []
    listA.push({ nextId: fiber.toId, fiber, cost })
    adj.set(fiber.fromId, listA)
    const listB = adj.get(fiber.toId) ?? []
    listB.push({ nextId: fiber.fromId, fiber, cost })
    adj.set(fiber.toId, listB)
  }

  const dist = new Map<string, number>([[fromId, 0]])
  const prev = new Map<string, { node: string; fiber: BackboneFiber }>()
  const visited = new Set<string>()

  while (true) {
    let bestNode: string | null = null
    let bestDist = Infinity
    for (const [node, d] of dist) {
      if (!visited.has(node) && d < bestDist) {
        bestDist = d
        bestNode = node
      }
    }
    if (!bestNode) break
    if (bestNode === toId) break
    visited.add(bestNode)

    for (const edge of adj.get(bestNode) || []) {
      if (visited.has(edge.nextId)) continue
      const alt = bestDist + edge.cost
      if (alt < (dist.get(edge.nextId) ?? Infinity)) {
        dist.set(edge.nextId, alt)
        prev.set(edge.nextId, { node: bestNode, fiber: edge.fiber })
      }
    }
  }

  if (!prev.has(toId)) return null
  const path: BackboneFiber[] = []
  let cur = toId
  while (cur !== fromId) {
    const step = prev.get(cur)
    if (!step) return null
    path.push(step.fiber)
    cur = step.node
  }
  return path.reverse()
}

function toTracerouteHop(fiber: BackboneFiber, from: BackboneStation, to: BackboneStation, fault: boolean, faultReason?: string): TracerouteHop {
  const { velocityKmS, percentC } = opticalVelocity(fiber.distanceKm, fiber.latencyMs)
  return {
    fiberId: fiber.id,
    label: fiber.label,
    fromId: from.id,
    toId: to.id,
    fromCode: from.code,
    toCode: to.code,
    latencyMs: fiber.latencyMs,
    measured: fiber.measured,
    distanceKm: fiber.distanceKm,
    velocityKmS,
    percentC,
    kind: fiber.kind,
    fault,
    faultReason,
  }
}

export function computeActiveRoute(
  graph: BackboneGraph,
  fromId: string | null,
  toId: string | null,
  cutIds: ReadonlySet<string>,
): ActiveRouteTelemetry {
  const from = fromId ? graph.stationMap.get(fromId) ?? null : null
  const to = toId ? graph.stationMap.get(toId) ?? null : null
  const faultFiberIds = new Set<string>()
  for (const fiber of graph.fibers) {
    if (cutIds.has(fiber.id) || cutIds.has(fiber.fromId) || cutIds.has(fiber.toId) || !fiber.healthy) {
      faultFiberIds.add(fiber.id)
    }
  }

  if (!from || !to) {
    return {
      from,
      to,
      reachable: false,
      rerouted: false,
      primaryMs: 0,
      rttMs: 0,
      baselineMs: 0,
      deltaMs: 0,
      distanceKm: 0,
      velocityKmS: 0,
      percentC: 0,
      hops: [],
      faultHops: [],
      activeFiberIds: new Set(),
      faultFiberIds,
      sparkline: [],
    }
  }

  const baselinePath = findShortestPath(graph, from.id, to.id, new Set(), true) || []
  const baselineMs = Math.round(baselinePath.reduce((sum, f) => sum + f.latencyMs, 0) * 10) / 10
  const activePath = findShortestPath(graph, from.id, to.id, cutIds, false)

  // Determine which baseline fibers were broken by current cuts or real outages
  const faultHops: TracerouteHop[] = []
  const seenFault = new Set<string>()
  for (const fiber of baselinePath) {
    if (!isFiberOperational(fiber, cutIds, graph.stationMap, false) && !seenFault.has(fiber.id)) {
      seenFault.add(fiber.id)
      const fStation = graph.stationMap.get(fiber.fromId)!
      const tStation = graph.stationMap.get(fiber.toId)!
      const reason = cutIds.has(fiber.id) || cutIds.has(fiber.fromId) || cutIds.has(fiber.toId) ? 'Simulated Cut' : 'Offline'
      faultHops.push(toTracerouteHop(fiber, fStation, tStation, true, reason))
    }
  }
  // Also surface manually cut fibers even if they weren't on baseline
  for (const id of cutIds) {
    const fiber = graph.fiberMap.get(id)
    if (fiber && !seenFault.has(fiber.id)) {
      seenFault.add(fiber.id)
      const fStation = graph.stationMap.get(fiber.fromId)
      const tStation = graph.stationMap.get(fiber.toId)
      if (fStation && tStation) {
        faultHops.push(toTracerouteHop(fiber, fStation, tStation, true, 'Simulated Cut'))
      }
    }
  }

  if (!activePath || activePath.length === 0) {
    return {
      from,
      to,
      reachable: false,
      rerouted: faultHops.length > 0,
      primaryMs: 0,
      rttMs: 0,
      baselineMs,
      deltaMs: 0,
      distanceKm: 0,
      velocityKmS: 0,
      percentC: 0,
      hops: [],
      faultHops,
      activeFiberIds: new Set(),
      faultFiberIds,
      sparkline: [],
    }
  }

  const hops: TracerouteHop[] = []
  const activeFiberIds = new Set<string>()
  let cursor = from.id
  for (const fiber of activePath) {
    activeFiberIds.add(fiber.id)
    const forward = fiber.fromId === cursor
    const hopFrom = graph.stationMap.get(forward ? fiber.fromId : fiber.toId)!
    const hopTo = graph.stationMap.get(forward ? fiber.toId : fiber.fromId)!
    cursor = hopTo.id
    hops.push(toTracerouteHop(fiber, hopFrom, hopTo, false))
  }

  const totalMs = Math.round(hops.reduce((sum, h) => sum + h.latencyMs, 0) * 10) / 10
  const distanceKm = Math.round(hops.reduce((sum, h) => sum + h.distanceKm, 0))
  const primaryMs = Math.round((totalMs / 2) * 10) / 10
  const rttMs = totalMs
  const { velocityKmS, percentC } = opticalVelocity(distanceKm, primaryMs)
  const baselineIds = baselinePath.map((f) => f.id).join(',')
  const activeIds = activePath.map((f) => f.id).join(',')
  const rerouted = baselinePath.length > 0 && baselineIds !== activeIds
  const deltaMs = baselineMs > 0 ? Math.round((totalMs - baselineMs) * 10) / 10 : 0

  // Build expressive optical propagation profile across hops (ingress ramp -> subsea cruise -> metro tail)
  const sparkline: Array<{ label: string; velocityKmS: number; latencyMs: number }> = []
  hops.forEach((h, idx) => {
    const v = h.velocityKmS
    const dip = Math.round(v * (h.kind === 'terrestrial' ? 0.42 : 0.62))
    const peak = Math.min(204000, Math.round(v * (h.kind === 'subsea' ? 1.06 : 0.88)))
    if (idx === 0) {
      sparkline.push({ label: h.fromCode, velocityKmS: Math.round(v * 0.34), latencyMs: h.latencyMs })
    }
    sparkline.push(
      { label: `${h.fromCode}↗`, velocityKmS: peak, latencyMs: h.latencyMs },
      { label: idx === hops.length - 1 ? h.toCode : h.toCode, velocityKmS: dip, latencyMs: h.latencyMs },
    )
  })
  if (sparkline.length > 0) {
    sparkline[sparkline.length - 1].velocityKmS = Math.round(hops[hops.length - 1].velocityKmS * 0.52)
  }

  return {
    from,
    to,
    reachable: true,
    rerouted,
    primaryMs,
    rttMs,
    baselineMs,
    deltaMs,
    distanceKm,
    velocityKmS,
    percentC,
    hops,
    faultHops,
    activeFiberIds,
    faultFiberIds,
    sparkline,
  }
}

export function formatSpeedCompact(bytesPerSec: number): string {
  const bits = Math.max(0, bytesPerSec) * 8
  if (bits >= 1e9) return `${(bits / 1e9).toFixed(2)} Gbps`
  if (bits >= 1e6) return `${(bits / 1e6).toFixed(1)} Mbps`
  if (bits >= 1e3) return `${(bits / 1e3).toFixed(0)} Kbps`
  return `${Math.round(bits)} bps`
}
