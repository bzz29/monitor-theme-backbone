// The lines drawn on the globe and the map: one per node per latency probe,
// from where the probe target is to the node, coloured by that probe's latest
// round trip. monitor measures exactly this (each node pinging the targets the
// operator configured); it does not measure paths between nodes, so no line
// claims one.
import type { BackboneStation } from '../backbone/backbone-model'
import type { ProbePingSeries } from '../types'
import { latencyCss } from './latency-palette.ts'

export type LonLat = [number, number]

export type ProbeLink = {
  id: string
  stationId: string
  probe: string
  from: LonLat
  to: LonLat
  /** Latest round trip in ms; 0 when there is no answer. */
  ms: number
  lossPct: number
  online: boolean
  css: string
  hex: number
}

// Where a probe named after a Chinese city or province sits: the capital.
const PLACES: Array<[RegExp, LonLat]> = [
  [/北京|beijing/i, [116.4, 39.9]],
  [/上海|shanghai/i, [121.47, 31.23]],
  [/深圳|shenzhen/i, [114.06, 22.54]],
  [/广州|广东|guangzhou|guangdong/i, [113.26, 23.13]],
  [/杭州|浙江|hangzhou|zhejiang/i, [120.15, 30.27]],
  [/南京|江苏|nanjing|jiangsu/i, [118.8, 32.06]],
  [/苏州/i, [120.62, 31.3]],
  [/成都|四川|chengdu|sichuan/i, [104.07, 30.67]],
  [/重庆|chongqing/i, [106.55, 29.56]],
  [/武汉|湖北|wuhan|hubei/i, [114.31, 30.59]],
  [/长沙|湖南|changsha|hunan/i, [112.94, 28.23]],
  [/西安|陕西|xi'?an|shaanxi/i, [108.94, 34.34]],
  [/郑州|河南|zhengzhou|henan/i, [113.63, 34.75]],
  [/青岛/i, [120.38, 36.07]],
  [/济南|山东|jinan|shandong/i, [117.0, 36.65]],
  [/厦门/i, [118.09, 24.48]],
  [/福州|福建|fuzhou|fujian/i, [119.3, 26.08]],
  [/天津|tianjin/i, [117.2, 39.13]],
  [/沈阳|辽宁|shenyang|liaoning/i, [123.43, 41.8]],
  [/大连/i, [121.61, 38.91]],
  [/哈尔滨|黑龙江|harbin|heilongjiang/i, [126.53, 45.8]],
  [/长春|吉林|changchun|jilin/i, [125.32, 43.88]],
  [/石家庄|河北|shijiazhuang|hebei/i, [114.5, 38.04]],
  [/太原|山西|taiyuan|shanxi/i, [112.55, 37.87]],
  [/合肥|安徽|hefei|anhui/i, [117.27, 31.86]],
  [/南昌|江西|nanchang|jiangxi/i, [115.86, 28.68]],
  [/南宁|广西|nanning|guangxi/i, [108.37, 22.82]],
  [/昆明|云南|kunming|yunnan/i, [102.83, 24.88]],
  [/贵阳|贵州|guiyang|guizhou/i, [106.71, 26.58]],
  [/兰州|甘肃|lanzhou|gansu/i, [103.83, 36.06]],
  [/乌鲁木齐|新疆|urumqi|xinjiang/i, [87.62, 43.82]],
  [/呼和浩特|内蒙古|hohhot|inner mongolia/i, [111.75, 40.84]],
  [/海口|海南|haikou|hainan/i, [110.33, 20.03]],
  [/拉萨|西藏|lhasa|tibet/i, [91.11, 29.65]],
  [/西宁|青海|xining|qinghai/i, [101.78, 36.62]],
  [/银川|宁夏|yinchuan|ningxia/i, [106.23, 38.49]],
  [/香港|hong\s*kong/i, [114.17, 22.32]],
  [/台北|台湾|taipei|taiwan/i, [121.56, 25.04]],
]

// A probe named only after its carrier: where that carrier's backbone meets
// the world, as a stand-in (上海 for 电信, 北京 for 联通, 广州 for 移动).
const CARRIER_DEFAULT: Record<string, LonLat> = {
  telecom: [121.47, 31.23],
  unicom: [116.4, 39.9],
  mobile: [113.26, 23.13],
}

function carrierOf(row: ProbePingSeries): string | undefined {
  if (row.isp === 'telecom' || row.isp === 'unicom' || row.isp === 'mobile') return row.isp
  const s = row.label.toLowerCase()
  if (/电信|telecom|chinanet|\bct\b/.test(s)) return 'telecom'
  if (/联通|unicom|\bcu\b/.test(s)) return 'unicom'
  if (/移动|mobile|cmcc|\bcm\b/.test(s)) return 'mobile'
  return undefined
}

/** Where a probe target is, from its name; undefined when the name places it nowhere known. */
export function probeTargetCoords(row: ProbePingSeries): LonLat | undefined {
  const name = row.label || ''
  for (const [re, at] of PLACES) if (re.test(name)) return at
  const carrier = carrierOf(row)
  return carrier ? CARRIER_DEFAULT[carrier] : undefined
}

export type ProbeTarget = { id: string; at: LonLat; label: string }

/** The places the lines start from, labelled with the probes' own names (e.g. 电信, 上海联通). */
export function probeTargets(links: ProbeLink[]): ProbeTarget[] {
  const byPlace = new Map<string, { at: LonLat; names: string[] }>()
  for (const l of links) {
    const id = `${l.from[0]},${l.from[1]}`
    const entry = byPlace.get(id) ?? { at: l.from, names: [] }
    if (!entry.names.includes(l.probe)) entry.names.push(l.probe)
    byPlace.set(id, entry)
  }
  return [...byPlace].map(([id, e]) => ({
    id,
    at: e.at,
    label: e.names.slice(0, 2).join(' / ') + (e.names.length > 2 ? ` +${e.names.length - 2}` : ''),
  }))
}

/**
 * Up to three links per node: the carriers' probes when named, else the first
 * three probes that can be placed. Nodes without placeable probes get none.
 */
export function buildProbeLinks(stations: BackboneStation[], pick: (series?: ProbePingSeries[]) => ProbePingSeries[]): ProbeLink[] {
  const links: ProbeLink[] = []
  for (const st of stations) {
    if (st.virtual || !st.server) continue
    const rows = pick(st.server.ping).filter((r) => probeTargetCoords(r))
    const seen = new Set<string>()
    for (const row of rows) {
      const from = probeTargetCoords(row)!
      const key = `${from[0]},${from[1]}`
      // Two probes in the same city would draw the same arc twice.
      if (seen.has(key)) continue
      seen.add(key)
      const last = row.buckets[row.buckets.length - 1]
      const timedOut = !!last && last.ms === 0 && last.loss >= 100
      const ms = timedOut ? 0 : row.current_ms
      const online = st.online && !timedOut
      links.push({
        id: `${st.id}::${row.key || row.label}`,
        stationId: st.id,
        probe: row.label,
        from,
        to: st.coords,
        ms,
        lossPct: row.loss_pct,
        online,
        css: latencyCss(ms, online),
        hex: parseInt(latencyCss(ms, online).slice(1), 16),
      })
    }
  }
  return links
}
