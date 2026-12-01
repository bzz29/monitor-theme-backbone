import { createContext, useContext } from 'react'

export type BackboneLang = 'zh' | 'en'
export type BackboneColorMode = 'dark' | 'light'

export const BACKBONE_LANG_KEY = 'backbone-lang'
export const BACKBONE_COLOR_KEY = 'backbone-color-mode'

export function readBackboneLang(): BackboneLang {
  try {
    const saved = localStorage.getItem(BACKBONE_LANG_KEY)
    if (saved === 'en' || saved === 'zh') return saved
  } catch { /* ignore */ }
  return 'zh'
}

// monitor 主题：站长在主题设置里选的默认配色；访客自己切换过则以访客为准。
// 记在本地，下次打开时不用等设置返回就能按这个配色首屏渲染，避免浅色站点先闪一下深色。
const DEFAULT_COLOR_CACHE = 'backbone-default-color-mode'
let defaultColorMode: BackboneColorMode = (() => {
  try { return localStorage.getItem(DEFAULT_COLOR_CACHE) === 'light' ? 'light' : 'dark' } catch { return 'dark' }
})()
export function setBackboneDefaultColorMode(mode: BackboneColorMode) {
  defaultColorMode = mode
  try { localStorage.setItem(DEFAULT_COLOR_CACHE, mode) } catch { /* private mode */ }
}

export function readBackboneColorMode(): BackboneColorMode {
  try {
    const saved = localStorage.getItem(BACKBONE_COLOR_KEY)
    if (saved === 'light' || saved === 'dark') return saved
  } catch { /* ignore */ }
  return defaultColorMode
}

const DICT = {
  zh: {
    brandFallback: 'Global Optical Backbone',
    view3d: '3D 球体',
    viewRadar: '星环雷达',
    view2d: '2D 平面',
    viewTopology: '链路星图',
    viewOverview: '集群总览',
    fleetTitle: '节点机群',
    privacyOn: '关闭隐私脱敏',
    privacyOff: '开启隐私脱敏（隐藏真实节点名）',
    colorLight: '切换至浅色模式',
    colorDark: '切换至深色模式',
    langSwitch: 'EN',
    adminPanel: '管理后台',
    globalView: '全局视角',
    sandbox: '沙盘演练',
    restoreAll: '恢复全部',
    allNodes: '全部节点',
    online: '在线',
    offline: '离线',
    tabNodes: '节点矩阵',
    tabTraffic: '日流量与配额',
    tabBilling: '账单与剩余价值',
    tabInsights: '榜单与热力图',
    tabForward: '转发链监控',
    kpiOnline: '在线节点',
    kpiHealth: '集群健康分',
    kpiSpeed: '实时总吞吐',
    kpiTraffic: '周期累计流量',
    kpiCost: '月均成本 / 剩余价值',
    kpiExpiry: '近期到期预警',
    searchPlaceholder: '搜索节点名、地区、服务商…',
    allRegions: '全部地区',
    allCategories: '全部分类',
    sortDefault: '默认排序',
    sortHealth: '健康分 ↓',
    sortLatency: '延迟 ↑',
    sortTraffic: '流量 ↓',
    sortExpiry: '到期 ↑',
    sortCost: '月费 ↓',
    viewCards: '卡片',
    viewTable: '表格',
    noData: '暂无数据',
    dailyTrafficTitle: '全集群每日上下行流量趋势',
    quotaRankingTitle: '流量额度使用率排行',
    speedRankingTitle: '实时吞吐排行',
    billingMonthly: '月均总成本',
    billingYearly: '年化总成本',
    billingRemaining: '机群剩余总价值',
    billingDue30d: '30 天内待续费',
    expiryTimeline: '服务器续费与到期时间轴',
    costTable: '单机成本与剩余价值明细',
    heatmapTitle: '资源压力热力矩阵',
    boardHealth: '健康评分榜',
    boardLatency: '最低延迟榜',
    boardLoad: '资源压力榜',
    boardUptime: '最长在线榜',
    forwardOverviewTitle: '转发链 24h 可用率、选路与延迟矩阵',
    forwardEmpty: '当前后端未配置转发链数据',
    daysLeft: '天后到期',
    expired: '已过期',
    permanent: '永久',
    todayDue: '今天到期',
    renewLink: '前往续费',
    remainingValue: '剩余价值',
    monthlyCost: '月均成本',
    pricePerTb: '每 TB 成本',
    uplink: '上行',
    downlink: '下行',
    total: '合计',
    days7: '近 7 日',
    days30: '近 30 日',
    period: '当期',
    sysHistoryTitle: '系统负载与连接数历史趋势',
    dailyTrafficCardTitle: '每日上下行流量',
    billingCardTitle: '账单、到期与剩余价值',
    latencyHistoryTitle: '长周期延迟与丢包统计',
    specsTitle: '系统与网络规格',
    chainsTitle: '关联主控转发链路',
    unlocksTitle: 'AI 模型与流媒体解锁矩阵',
    close: '关闭',
    cpu: 'CPU',
    mem: '内存',
    disk: '硬盘',
    conns: 'TCP/UDP 连接',
    jitter: '抖动',
    avail24h: '24h 可用率',
    pairMatrix: '逐对延迟矩阵',
    branchRoutes: '分叉选路状态',
    e2eTrend: '端到端延迟历史',
    activeRoute: '当前使用',
    backupRoute: '备用路径',
    estTrafficHint: '基于累计计数估算',
    noBillingData: '暂无到期时间或续费价格数据',
    noDailyTraffic: '暂无每日流量历史记录',
    noSysHistory: '当前后端或时段暂无系统历史样本',
  },
  en: {
    brandFallback: 'Global Optical Backbone',
    view3d: '3D Globe',
    viewRadar: 'Orbit Radar',
    view2d: '2D Map',
    viewTopology: 'Link Graph',
    viewOverview: 'Fleet Hub',
    fleetTitle: 'Fleet',
    privacyOn: 'Disable privacy masking',
    privacyOff: 'Enable privacy masking',
    colorLight: 'Switch to light mode',
    colorDark: 'Switch to dark mode',
    langSwitch: '中',
    adminPanel: 'Admin',
    globalView: 'Global View',
    sandbox: 'Outage Lab',
    restoreAll: 'Restore All',
    allNodes: 'All Nodes',
    online: 'Online',
    offline: 'Offline',
    tabNodes: 'Nodes',
    tabTraffic: 'Traffic & Quota',
    tabBilling: 'Billing & Value',
    tabInsights: 'Rankings & Heatmap',
    tabForward: 'Forward SLA',
    kpiOnline: 'Online Nodes',
    kpiHealth: 'Fleet Health',
    kpiSpeed: 'Live Throughput',
    kpiTraffic: 'Cycle Traffic',
    kpiCost: 'Monthly / Residual',
    kpiExpiry: 'Expiring Soon',
    searchPlaceholder: 'Search node, region, provider…',
    allRegions: 'All Regions',
    allCategories: 'All Types',
    sortDefault: 'Default',
    sortHealth: 'Health ↓',
    sortLatency: 'Latency ↑',
    sortTraffic: 'Traffic ↓',
    sortExpiry: 'Expiry ↑',
    sortCost: 'Cost ↓',
    viewCards: 'Cards',
    viewTable: 'Table',
    noData: 'No data',
    dailyTrafficTitle: 'Fleet Daily Uplink / Downlink Traffic',
    quotaRankingTitle: 'Traffic Quota Utilization Ranking',
    speedRankingTitle: 'Live Throughput Ranking',
    billingMonthly: 'Monthly Spend',
    billingYearly: 'Annualized Spend',
    billingRemaining: 'Total Residual Value',
    billingDue30d: 'Due Within 30d',
    expiryTimeline: 'Renewal & Expiry Timeline',
    costTable: 'Per-Node Cost & Residual Value',
    heatmapTitle: 'Resource Pressure Heatmap',
    boardHealth: 'Top Health Score',
    boardLatency: 'Lowest Latency',
    boardLoad: 'Highest Load',
    boardUptime: 'Longest Uptime',
    forwardOverviewTitle: 'Forward Chains · 24h SLA, Branch Routes & Pair Matrix',
    forwardEmpty: 'No forward chain telemetry reported by backend',
    daysLeft: 'd left',
    expired: 'Expired',
    permanent: 'Lifetime',
    todayDue: 'Due today',
    renewLink: 'Renew',
    remainingValue: 'Residual Value',
    monthlyCost: 'Monthly Cost',
    pricePerTb: 'Cost / TB',
    uplink: 'Up',
    downlink: 'Down',
    total: 'Total',
    days7: '7d',
    days30: '30d',
    period: 'Cycle',
    sysHistoryTitle: 'System Load & Connections History',
    dailyTrafficCardTitle: 'Daily Traffic Breakdown',
    billingCardTitle: 'Billing, Renewal & Residual Value',
    latencyHistoryTitle: 'Long-Term Latency & Packet Loss',
    specsTitle: 'System & Network Specs',
    chainsTitle: 'Linked Forward Chains',
    unlocksTitle: 'AI & Streaming Unlock Matrix',
    close: 'Close',
    cpu: 'CPU',
    mem: 'RAM',
    disk: 'Disk',
    conns: 'TCP/UDP Conns',
    jitter: 'Jitter',
    avail24h: '24h SLA',
    pairMatrix: 'Pairwise Latency Matrix',
    branchRoutes: 'Branch Route Selection',
    e2eTrend: 'End-to-End Latency Trend',
    activeRoute: 'Selected',
    backupRoute: 'Standby',
    estTrafficHint: 'Estimated from cumulative counters',
    noBillingData: 'No expiry or billing metadata reported',
    noDailyTraffic: 'No daily traffic history yet',
    noSysHistory: 'No system history samples for this range/backend',
  },
} as const

export type BackboneMsgKey = keyof typeof DICT.zh

export interface BackboneUiContextValue {
  lang: BackboneLang
  setLang: (next: BackboneLang) => void
  colorMode: BackboneColorMode
  setColorMode: (next: BackboneColorMode) => void
  t: (key: BackboneMsgKey) => string
}

export const BackboneUiContext = createContext<BackboneUiContextValue>({
  lang: 'zh',
  setLang: () => {},
  colorMode: 'dark',
  setColorMode: () => {},
  t: (key) => DICT.zh[key],
})

export function makeTranslator(lang: BackboneLang): (key: BackboneMsgKey) => string {
  const table = DICT[lang] || DICT.zh
  return (key) => table[key]
}

export function useBackboneUi(): BackboneUiContextValue {
  return useContext(BackboneUiContext)
}
