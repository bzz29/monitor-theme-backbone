// Shapes of monitor hub's public API, as the hub serves them to an anonymous
// visitor. Fields marked optional are absent on older hubs.

export type MonitorMetrics = {
  uptime: number
  cpu: number
  load: [number, number, number]
  mem_total: number
  mem_used: number
  swap_total: number
  swap_used: number
  disk_total: number
  disk_used: number
  net_rx: number
  net_tx: number
  total_rx: number
  total_tx: number
  month_rx: number
  month_tx: number
  tcp: number
  udp: number
  procs: number
}

export type MonitorNode = {
  id: number
  name: string
  sort: number
  public?: boolean
  online: boolean
  /** ISO 3166-1 alpha-2, empty when the hub could not locate the node. */
  country: string
  group?: string
  public_remark?: string
  /** Unix seconds. */
  last_seen: number
  last_seen_ago?: number | null
  metrics: MonitorMetrics | null
  os: string
  kernel: string
  arch: string
  virt: string
  cpu_name: string
  cpu_cores: number
  mem_total: number
  swap_total: number
  disk_total: number
  agent_version?: string
  price: number
  currency: string
  billing_cycle: string
  expires_at: string | null
  expires_in?: number | null
  traffic_limit: number
  traffic_base?: number
  traffic_mode?: string
  traffic_reset_day?: number
  total_rx: number
  total_tx: number
  month_rx: number
  month_tx: number
  month_used?: number
  month_start?: string
  day_rx?: number
  day_tx?: number
}

export type MonitorMe = {
  authed?: boolean
  site_name?: string
  public_page?: boolean
  history_days?: number
}

export type MonitorMetricPoint = {
  ts: number
  cpu: number
  mem_used: number
  swap_used?: number
  disk_used: number
  net_rx: number
  net_tx: number
  tcp?: number
  udp?: number
  procs?: number
  /** Minutes in this point that hold data; the newest point holds only those elapsed. */
  minutes?: number
}

export type MonitorPingPoint = {
  task_id: number
  ts: number
  /** Bucket median in ms, null when every probe in the bucket failed. */
  latency: number | null
  band?: [number, number]
  /** Percent of the bucket's probes that failed, absent when none did. */
  loss?: number
}

export type MonitorHistory = {
  metrics?: MonitorMetricPoint[]
  ping?: MonitorPingPoint[]
  /** Probe names by task id. */
  probes?: Record<string, string>
  /** Percent of the whole window each probe lost, absent when it lost nothing. */
  loss?: Record<string, number>
  step?: number
}

export type ThemeSettings = {
  site_title: string
  color_mode: 'dark' | 'light'
  network_speed_unit: 'bits' | 'bytes'
  node_locations: string
  node_lines: string
  ping_isp: string
  ping_refresh_seconds: number
  visitor_trace: boolean
}
