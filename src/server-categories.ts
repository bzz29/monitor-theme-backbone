import type { ProbeServer } from './types.ts'
import { formatSize } from './probe-overview.ts'

export type ServerCategoryKey = 'relay' | 'residential' | 'landing' | 'infra'

export interface ServerCategoryMeta {
  key: ServerCategoryKey
  emoji: string
  label: string
  shortLabel: string
  subtitle: string
}

export const SERVER_CATEGORIES: readonly ServerCategoryMeta[] = [
  {
    key: 'relay',
    emoji: '🚀',
    label: '🚀 优化中转专线',
    shortLabel: '优化中转',
    subtitle: 'IEPL / IPLC 跨境专线 · CN2 GIA · 9929 · CMIN2 精品回程入口',
  },
  {
    key: 'residential',
    emoji: '🏠',
    label: '🏠 原生家宽节点',
    shortLabel: '原生家宽',
    subtitle: '原生住宅宽带 · 双 ISP / 家庭带宽出口节点',
  },
  {
    key: 'landing',
    emoji: '⚡',
    label: '⚡ 常规落地节点',
    shortLabel: '高速落地',
    subtitle: '常规 BGP / 4837 / 国际互联与流媒体落地节点',
  },
  {
    key: 'infra',
    emoji: '🖥️',
    label: '🖥️ 算力与基建',
    shortLabel: '算力基建',
    subtitle: '多核计算集群 · 建站网关 · 大内存基础服务节点',
  },
] as const

export const SERVER_CATEGORY_KEYS: readonly ServerCategoryKey[] = SERVER_CATEGORIES.map((item) => item.key)

const CATEGORY_MAP = new Map<ServerCategoryKey, ServerCategoryMeta>(
  SERVER_CATEGORIES.map((item) => [item.key, item]),
)

export function getCategoryMeta(key: ServerCategoryKey): ServerCategoryMeta {
  return CATEGORY_MAP.get(key)!
}

/**
 * 按服务器通用命名、实测回程线路与硬件特征归入四大资源矩阵分组：
 * 1. relay       — 优化中转专线（IEPL / IPLC / CN2 GIA / 9929 / CMIN2 / 显式三网优化与中转）
 * 2. residential — 原生家宽节点（显式家宽 / 住宅 / ISP / 常见海外宽带运营商）
 * 3. landing     — 常规落地节点（BGP / 4837 / 常规出海落地）
 * 4. infra       — 算力与基建（建站 / 网关 / 物理机 / 大公有云 / 8 核或 16G 以上高配节点）
 */
export function classifyServer(server: ProbeServer): ServerCategoryKey {
  const text = `${server.name || ''} ${server.provider_name || ''}`.toLowerCase()

  if (/建站|网关|gateway|监控|面板|主控|数据库|存储|算力|物理机|独服|bare\s*metal|dedicated|腾讯云|tencent|阿里云|aliyun|华为云|\bcn\s*[·.-]/.test(text)) {
    return 'infra'
  }
  if (/家宽|住宅|residential|双\s*isp|\bisp\b|原生\s*ip|at&t|\batt\b|verizon|comcast|xfinity|spectrum|frontier|seednet|hinet|chunghwa|starlink|\bwave\b|astound/.test(text)) {
    return 'residential'
  }
  if (/iepl|iplc|专线|中转|relay|三网优化|三网\s*9929|三网\s*cn2|cn2\s*gia|ctggia|9929|10099|cmin2|优化线路/.test(text)) {
    return 'relay'
  }

  const premiumRoute = (server.return_routes || []).some((route) =>
    /^(CN2GIA|CTGGIA|9929|10099|CMIN2|IEPL|IPLC)$/i.test((route.route_type || '').replace(/[^a-z0-9]/gi, '')),
  )
  if (premiumRoute) return 'relay'
  if ((server.cpu_cores ?? 0) >= 8 || (server.mem_total ?? 0) >= 16 * 1024 ** 3) return 'infra'
  return 'landing'
}

/** 提炼精简 CPU 型号（用于无标价自持算力卡片的规格铭牌）。 */
export function shortCpuModel(cpuModel?: string): string | undefined {
  if (!cpuModel) return undefined
  const raw = cpuModel
    .replace(/\(R\)|\(TM\)/gi, '')
    .replace(/\b(CPU|Processor|\d+-Core)\b/gi, '')
    .replace(/@\s*[\d.]+\s*GHz/gi, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (!raw || /qemu|common kvm|virtual/i.test(raw)) return undefined
  const ryzen = /Ryzen\s+\d+\s+\w+/i.exec(raw)
  if (ryzen) return ryzen[0]
  const xeon = /Xeon\s+(?:Gold\s+|Platinum\s+|Silver\s+|Bronze\s+)?[A-Z0-9-]+(?:\s+v\d+)?/i.exec(raw)
  if (xeon) return xeon[0]
  const epyc = /EPYC[-\s]+[A-Z0-9-]+/i.exec(raw)
  if (epyc) return epyc[0].replace(/-/g, ' ')
  return raw.length <= 24 ? raw : raw.slice(0, 24).trim()
}

/**
 * 未填写续费价格的自持物理机 / 独享家宽节点：展示硬件或独享资源铭牌，避免底部留白或显得缺数据。
 */
export function unpricedAssetBadge(server: ProbeServer): string | undefined {
  if (server.renewal_price !== undefined) return undefined
  const name = `${server.name || ''} ${server.provider_name || ''}`.toLowerCase()
  if (/家宽|住宅|residential|seednet|hinet|at&t|verizon|\bwave\b/.test(name)) {
    return '原生独享家宽'
  }
  const cpu = shortCpuModel(server.cpu_model)
  const cores = server.cpu_cores ? `${server.cpu_cores} 核` : ''
  const mem = server.mem_total && server.mem_total >= 4 * 1024 ** 3 ? formatSize(server.mem_total) : ''
  const spec = [cpu, cores, mem].filter(Boolean).slice(0, 2).join(' · ')
  return spec ? `${spec} · 自持算力` : '自持独享节点'
}

/** 全集群总核心、总内存、总存储汇总，用于顶部 KPI 区展示资源规模。 */
export function clusterHardwareSummary(servers: ProbeServer[]): {
  cores: number
  memBytes: number
  diskBytes: number
  shortText: string
  detailText: string
} | null {
  let cores = 0
  let memBytes = 0
  let diskBytes = 0
  for (const server of servers) {
    if (server.cpu_cores && server.cpu_cores > 0) cores += server.cpu_cores
    if (server.mem_total && server.mem_total > 0) memBytes += server.mem_total
    if (server.disk_total && server.disk_total > 0) diskBytes += server.disk_total
  }
  if (!cores && !memBytes && !diskBytes) return null
  const parts = [
    cores > 0 ? `${cores} 核` : '',
    memBytes > 0 ? `${formatSize(memBytes)} 内存` : '',
    diskBytes > 0 ? `${formatSize(diskBytes)} 存储` : '',
  ].filter(Boolean)
  const shortParts = [
    cores > 0 ? `${cores} 核` : '',
    memBytes > 0 ? formatSize(memBytes) : '',
  ].filter(Boolean)
  return {
    cores,
    memBytes,
    diskBytes,
    shortText: shortParts.join(' / '),
    detailText: `集群总规模：${parts.join(' · ')}`,
  }
}
