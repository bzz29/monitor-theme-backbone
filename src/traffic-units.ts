// Byte figures as monitor writes them. Memory and disk count in 1024s. A
// node's traffic counts in whatever its provider bills by (the hub's
// `traffic_base`, 1000 or 1024), so the quota typed into the panel reads back
// as typed: a 1 TB plan billed in thousands shows "1.00 TB", not "931 GB".

export function trafficBase(server?: { traffic_base?: number }): 1000 | 1024 {
  return server?.traffic_base === 1000 ? 1000 : 1024
}

export function formatBytes(n?: number, base: 1000 | 1024 = 1024): string {
  if (n === undefined || !Number.isFinite(n) || n <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB']
  let v = n
  let u = 0
  while (v >= base && u < units.length - 1) {
    v /= base
    u++
  }
  return `${v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)} ${units[u]}`
}
