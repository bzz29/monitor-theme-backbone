import type { BackboneGraph, BackboneStation } from './backbone-model'

export interface AdminMemberRoute {
  relay_name: string
  landing_name: string
  node_name?: string
  hits: number
  last_seen: string | null
}

export interface AdminMemberClientIp {
  ip: string
  server_name: string
  node_name?: string
  hits: number
  first_seen?: string | null
  last_seen: string | null
  city?: string | null
  region?: string | null
  country?: string | null
  isp?: string | null
  asn?: number | null
  lat?: number | null
  lon?: number | null
}

export interface AdminMemberTopNode {
  server_name: string
  node_name: string
  bytes: number
}

export interface AdminMemberEntry {
  username: string
  nickname: string
  role: string
  is_self?: boolean
  package_name: string
  online_now: boolean
  active_today: boolean
  last_seen: string | null
  today_bytes: number
  cycle_bytes: number
  traffic_limit_bytes: number
  peak_down_bps: number
  peak_up_bps: number
  active_nodes_today: number
  active_routes: AdminMemberRoute[]
  client_ips: AdminMemberClientIp[]
  top_nodes: AdminMemberTopNode[]
}

export interface AdminMemberActivityPayload {
  access_level?: 'admin' | 'public'
  admin_user: string | null
  generated_at: string
  include_self: boolean
  excluded_usernames: string[]
  summary: {
    package_names: string[]
    total_members: number
    online_now: number
    active_today: number
    today_bytes: number
    external_ip_count: number
    relay_route_count: number
  }
  members: AdminMemberEntry[]
}

export interface MemberGlobePin {
  id: string
  role: 'client-ip' | 'relay' | 'landing'
  label: string
  cityLabel: string
  memberNames: string[]
  sub?: string
  coords: [number, number]
  username: string
  stationId?: string
  online: boolean
}

export interface MemberGlobeArc {
  id: string
  kind: 'client-to-landing' | 'relay-to-landing'
  fromCoords: [number, number]
  toCoords: [number, number]
  username: string
  online: boolean
  hits: number
}

export interface MemberGlobeOverlay {
  pins: MemberGlobePin[]
  arcs: MemberGlobeArc[]
  activeHubCodes: Set<string>
  focusCoords: [number, number] | null
}

const CITY_ZH_MAP: Record<string, string> = {
  shenzhen: '深圳',
  guangzhou: '广州',
  dongguan: '东莞',
  foshan: '佛山',
  zhuhai: '珠海',
  huizhou: '惠州',
  zhongshan: '中山',
  shanghai: '上海',
  beijing: '北京',
  suzhou: '苏州',
  zhenjiang: '镇江',
  nanjing: '南京',
  wuxi: '无锡',
  changzhou: '常州',
  hangzhou: '杭州',
  ningbo: '宁波',
  wenzhou: '温州',
  hefei: '合肥',
  wuhan: '武汉',
  changsha: '长沙',
  chengdu: '成都',
  chongqing: '重庆',
  xian: '西安',
  "xi'an": '西安',
  xiamen: '厦门',
  fuzhou: '福州',
  qingdao: '青岛',
  jinan: '济南',
  tianjin: '天津',
  zhengzhou: '郑州',
  shenyang: '沈阳',
  dalian: '大连',
  harbin: '哈尔滨',
  kunming: '昆明',
  nanning: '南宁',
  'hong kong': '香港',
  macau: '澳门',
  macao: '澳门',
  taipei: '台北',
  kaohsiung: '高雄',
  taichung: '台中',
  tokyo: '东京',
  osaka: '大阪',
  singapore: '新加坡',
  seoul: '首尔',
  'los angeles': '洛杉矶',
  'san jose': '圣何塞',
  'san francisco': '旧金山',
  seattle: '西雅图',
  dallas: '达拉斯',
  'new york': '纽约',
  frankfurt: '法兰克福',
  london: '伦敦',
  amsterdam: '阿姆斯特丹',
  paris: '巴黎',
  sydney: '悉尼',
}

export function localizeMemberCity(
  city?: string | null,
  region?: string | null,
  country?: string | null,
): string {
  const raw = [city, region, country].find((s) => typeof s === 'string' && s.trim().length > 0)?.trim()
  if (!raw) return '外部访客'
  const mapped = CITY_ZH_MAP[raw.toLowerCase()]
  return mapped || raw
}

export function formatBytesCompact(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let val = bytes
  let idx = 0
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024
    idx++
  }
  if (idx <= 1) return `${Math.round(val)} ${units[idx]}`
  return `${val >= 100 ? val.toFixed(0) : val >= 10 ? val.toFixed(1) : val.toFixed(2)} ${units[idx]}`
}

export function formatRelativeTime(iso: string | null | undefined, nowMs = Date.now()): string {
  if (!iso) return '—'
  const ts = Date.parse(iso)
  if (!Number.isFinite(ts)) return '—'
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000))
  if (diffSec < 90) return '刚刚'
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}分钟前`
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}小时前`
  return `${Math.floor(diffSec / 86400)}天前`
}

export function maskMemberUsername(name: string, mask: boolean): string {
  if (!mask || !name) return name
  if (name.length <= 2) return `${name[0]}*`
  return `${name[0]}${'*'.repeat(Math.min(4, name.length - 2))}${name[name.length - 1]}`
}

export interface CompactClientIpGroup extends AdminMemberClientIp {
  serverCount: number
}

/** Merge repeated records of the same client IP hitting multiple landing servers so cards stay crisp. */
export function compactMemberClientIps(ips: AdminMemberClientIp[]): CompactClientIpGroup[] {
  const byKey = new Map<string, { entry: CompactClientIpGroup; servers: Set<string>; latestTs: number }>()
  for (const cip of ips) {
    const cityKey = localizeMemberCity(cip.city, cip.region, cip.country)
    const key = `${cip.ip}|${cityKey}`
    const ts = cip.last_seen ? Date.parse(cip.last_seen) || 0 : 0
    const prev = byKey.get(key)
    if (!prev) {
      byKey.set(key, {
        entry: { ...cip, serverCount: 1 },
        servers: new Set([cip.server_name]),
        latestTs: ts,
      })
    } else {
      prev.entry.hits += cip.hits
      prev.servers.add(cip.server_name)
      prev.entry.serverCount = prev.servers.size
      if (ts > prev.latestTs) {
        prev.latestTs = ts
        prev.entry.last_seen = cip.last_seen
        prev.entry.server_name = cip.server_name
      }
    }
  }
  return [...byKey.values()]
    .sort((a, b) => b.latestTs - a.latestTs || b.entry.hits - a.entry.hits)
    .map((v) => v.entry)
}

function findStationByName(graph: BackboneGraph, serverName: string): BackboneStation | null {
  if (!serverName) return null
  const needle = serverName.trim().toLowerCase()
  const exact = graph.stations.find((s) => !s.virtual && s.name.trim().toLowerCase() === needle)
  if (exact) return exact
  return (
    graph.stations.find(
      (s) =>
        !s.virtual &&
        (s.name.toLowerCase().includes(needle) || needle.includes(s.name.toLowerCase())),
    ) ?? null
  )
}

export function formatMemberPinDisplay(pin: MemberGlobePin, maskNames: boolean): string {
  const names = pin.memberNames.map((n) => maskMemberUsername(n, maskNames))
  if (names.length <= 1) {
    return `${names[0] || pin.username} · ${pin.cityLabel}`
  }
  return `${pin.cityLabel} · ${names[0]} 等${names.length}人`
}

export function buildMemberGlobeOverlay(
  members: AdminMemberEntry[],
  selectedUsername: string | null,
  graph: BackboneGraph,
): MemberGlobeOverlay {
  const targetMembers = selectedUsername
    ? members.filter((m) => m.username === selectedUsername)
    : members.filter((m) => m.online_now || m.active_today || m.client_ips.length > 0).slice(0, 8)

  const pins: MemberGlobePin[] = []
  const arcs: MemberGlobeArc[] = []
  const seenArcKeys = new Set<string>()
  const activeHubCodes = new Set<string>()
  let focusCoords: [number, number] | null = null

  // Cluster radius in degrees: merge overlapping same-city pins in overview mode so labels never stack on one spot
  const clusterDeg = selectedUsername ? 0.35 : 0.55

  for (const m of targetMembers) {
    const compactedIps = compactMemberClientIps(m.client_ips)
    // In overview mode, show 1 primary (most recent) city per member; clicking a member expands up to 6 cities
    const maxPinsPerMember = selectedUsername ? 6 : 1
    let addedPinsForMember = 0
    const seenMemberCity = new Set<string>()

    for (const cip of compactedIps) {
      const dst = findStationByName(graph, cip.server_name)
      if (dst) activeHubCodes.add(dst.code)
      if (
        typeof cip.lon === 'number' &&
        typeof cip.lat === 'number' &&
        Number.isFinite(cip.lon) &&
        Number.isFinite(cip.lat)
      ) {
        const srcCoords: [number, number] = [cip.lon, cip.lat]
        if (!focusCoords) focusCoords = srcCoords
        const cityLabel = localizeMemberCity(cip.city, cip.region, cip.country)
        const displayMember = m.nickname || m.username

        if (addedPinsForMember < maxPinsPerMember && !seenMemberCity.has(cityLabel)) {
          seenMemberCity.add(cityLabel)
          addedPinsForMember++

          const existingCluster = pins.find(
            (p) => Math.hypot(p.coords[0] - srcCoords[0], p.coords[1] - srcCoords[1]) <= clusterDeg,
          )
          if (existingCluster) {
            if (!existingCluster.memberNames.includes(displayMember)) {
              existingCluster.memberNames.push(displayMember)
            }
            existingCluster.online = existingCluster.online || m.online_now
            existingCluster.label = formatMemberPinDisplay(existingCluster, false)
          } else {
            const pin: MemberGlobePin = {
              id: `city:${cityLabel}:${srcCoords[0].toFixed(1)},${srcCoords[1].toFixed(1)}:${selectedUsername || 'all'}`,
              role: 'client-ip',
              label: `${displayMember} · ${cityLabel}`,
              cityLabel,
              memberNames: [displayMember],
              sub: cip.isp || cip.ip,
              coords: srcCoords,
              username: m.username,
              online: m.online_now,
            }
            pins.push(pin)
          }
        }

        if (dst && addedPinsForMember <= maxPinsPerMember) {
          const arcKey = `ip-arc:${m.username}:${cityLabel}->${dst.code}`
          if (!seenArcKeys.has(arcKey)) {
            seenArcKeys.add(arcKey)
            arcs.push({
              id: arcKey,
              kind: 'client-to-landing',
              fromCoords: srcCoords,
              toCoords: dst.coords,
              username: m.username,
              online: m.online_now,
              hits: cip.hits,
            })
          }
        }
      }
    }

    for (const rt of m.active_routes.slice(0, selectedUsername ? 6 : 2)) {
      const relay = findStationByName(graph, rt.relay_name)
      const landing = findStationByName(graph, rt.landing_name)
      if (relay) activeHubCodes.add(relay.code)
      if (landing) {
        activeHubCodes.add(landing.code)
        if (!focusCoords) focusCoords = landing.coords
      }
      if (relay && landing) {
        const arcKey = `rt:${relay.code}->${landing.code}:${selectedUsername ? m.username : 'all'}`
        if (!seenArcKeys.has(arcKey)) {
          seenArcKeys.add(arcKey)
          arcs.push({
            id: arcKey,
            kind: 'relay-to-landing',
            fromCoords: relay.coords,
            toCoords: landing.coords,
            username: m.username,
            online: m.online_now,
            hits: rt.hits,
          })
        }
      }
    }
  }

  return { pins, arcs, activeHubCodes, focusCoords }
}

export interface OverlayLabelInput {
  id: string
  anchorX: number
  anchorY: number
  width: number
  height: number
  priority: number
  preferOffset?: [number, number]
}

export interface ScreenBoxObstacle {
  x: number
  y: number
  width: number
  height: number
}

export interface PlacedOverlayLabel {
  id: string
  anchorX: number
  anchorY: number
  x: number
  y: number
  shifted: boolean
}

function boxesOverlap(
  ax: number,
  ay: number,
  aw: number,
  ah: number,
  bx: number,
  by: number,
  bw: number,
  bh: number,
  pad = 6,
): boolean {
  return Math.abs(ax - bx) < (aw + bw) * 0.5 + pad && Math.abs(ay - by) < (ah + bh) * 0.5 + pad
}

/**
 * Deterministic 2D screen-space anti-collision callout solver for 3D globe floating pins.
 * Fans crowded labels cleanly around their spire anchors while avoiding other pills, city markers, and side panels.
 */
export function layoutGlobeOverlayLabels(
  items: OverlayLabelInput[],
  obstacles: ScreenBoxObstacle[],
  bounds: { minX: number; maxX: number; minY: number; maxY: number },
): PlacedOverlayLabel[] {
  const ordered = [...items].sort(
    (a, b) => b.priority - a.priority || a.anchorY - b.anchorY || a.anchorX - b.anchorX,
  )
  const placedBoxes: Array<{ x: number; y: number; w: number; h: number }> = []
  const result = new Map<string, PlacedOverlayLabel>()

  const baseOffsets: Array<[number, number]> = [
    [0, -26],
    [0, 28],
    [-82, -26],
    [82, -26],
    [-88, 22],
    [88, 22],
    [-112, 0],
    [112, 0],
    [0, -56],
    [0, 58],
    [-96, -54],
    [96, -54],
    [-102, 54],
    [102, 54],
    [-148, -28],
    [148, -28],
    [-148, 28],
    [148, 28],
    [0, -88],
    [0, 88],
    [-118, -84],
    [118, -84],
    [-118, 84],
    [118, 84],
    [-168, -68],
    [-168, 68],
    [168, -68],
    [168, 68],
  ]

  for (const item of ordered) {
    const hw = item.width * 0.5
    const hh = item.height * 0.5
    const candidates: Array<[number, number]> = item.preferOffset
      ? [item.preferOffset, ...baseOffsets]
      : baseOffsets

    let bestX = item.anchorX
    let bestY = item.anchorY - 26
    let bestScore = Infinity

    for (const [ox, oy] of candidates) {
      const cx = Math.max(bounds.minX + hw, Math.min(bounds.maxX - hw, item.anchorX + ox))
      const cy = Math.max(bounds.minY + hh, Math.min(bounds.maxY - hh, item.anchorY + oy))

      let score = Math.hypot(cx - item.anchorX, cy - item.anchorY) * 0.85
      // Penalize clamping away from desired offset (near screen edges or right-side panel)
      score += Math.hypot(cx - (item.anchorX + ox), cy - (item.anchorY + oy)) * 18

      for (const pb of placedBoxes) {
        if (boxesOverlap(cx, cy, item.width, item.height, pb.x, pb.y, pb.w, pb.h, 8)) {
          score += 12_000
        }
      }
      for (const ob of obstacles) {
        if (boxesOverlap(cx, cy, item.width, item.height, ob.x, ob.y, ob.width, ob.height, 6)) {
          score += 2_600
        }
      }
      if (score < bestScore) {
        bestScore = score
        bestX = cx
        bestY = cy
        if (score < 40) break
      }
    }

    // Final guarantee: if still colliding with a previously placed label, push clear vertically
    let guard = 0
    while (
      guard < 8 &&
      placedBoxes.some((pb) => boxesOverlap(bestX, bestY, item.width, item.height, pb.x, pb.y, pb.w, pb.h, 6))
    ) {
      guard++
      const dir = guard % 2 === 1 ? -1 : 1
      const step = Math.ceil(guard / 2) * (item.height + 10)
      const tryY = Math.max(bounds.minY + hh, Math.min(bounds.maxY - hh, item.anchorY + dir * step))
      if (!placedBoxes.some((pb) => boxesOverlap(bestX, tryY, item.width, item.height, pb.x, pb.y, pb.w, pb.h, 6))) {
        bestY = tryY
        break
      }
    }

    placedBoxes.push({ x: bestX, y: bestY, w: item.width, h: item.height })
    result.set(item.id, {
      id: item.id,
      anchorX: item.anchorX,
      anchorY: item.anchorY,
      x: bestX,
      y: bestY,
      shifted: Math.hypot(bestX - item.anchorX, bestY - item.anchorY) > 28,
    })
  }

  return items.map((it) => result.get(it.id)!)
}
