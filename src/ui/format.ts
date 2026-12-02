// Small display helpers shared by the monitor-style components in src/ui.

/** Any ISO 3166-1 alpha-2 code as a flag (the bundled flag font draws it on Windows too). */
export function flagOf(code?: string): string {
  const c = (code || '').trim().toUpperCase()
  if (!/^[A-Z]{2}$/.test(c)) return '🌐'
  return String.fromCodePoint(0x1f1e6 + c.charCodeAt(0) - 65, 0x1f1e6 + c.charCodeAt(1) - 65)
}

/** 3 天 / 5 小时 / 12 分钟 — the largest whole unit, as status pills read. */
export function shortDuration(seconds?: number, en = false): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '—'
  const d = Math.floor(seconds / 86400)
  if (d >= 1) return en ? `${d}d` : `${d} 天`
  const h = Math.floor(seconds / 3600)
  if (h >= 1) return en ? `${h}h` : `${h} 小时`
  const m = Math.max(1, Math.floor(seconds / 60))
  return en ? `${m}m` : `${m} 分钟`
}

/** Seconds since an ISO time, or undefined. */
export function secondsSince(iso?: string): number | undefined {
  if (!iso) return undefined
  const t = Date.parse(iso)
  return Number.isFinite(t) ? Math.max(0, (Date.now() - t) / 1000) : undefined
}

export function pct(used?: number, total?: number): number | undefined {
  if (typeof used !== 'number' || typeof total !== 'number' || !(total > 0)) return undefined
  return Math.min(100, Math.max(0, (used / total) * 100))
}

/** Usage level for bars: calm below 70 %, amber to 90 %, red past it. */
export function levelOf(p?: number): 'ok' | 'warn' | 'hot' | 'none' {
  if (typeof p !== 'number') return 'none'
  return p >= 90 ? 'hot' : p >= 70 ? 'warn' : 'ok'
}
