// Ranges offered by the history charts. The original controller kept 1–7 days;
// monitor keeps up to 365, so 14 and 30 days are offered when retention allows.
export type ProbeRange = '1h' | '6h' | '24h' | '2d' | '3d' | '4d' | '5d' | '6d' | '7d' | '14d' | '30d'
export type ProbeRangeOption = { key: ProbeRange; label: string }

const MAX_DAYS = 30
const DAY_PICKS = [3, 7, 14, 30]

export function probeHistoryDays(value?: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? Math.min(MAX_DAYS, Math.max(1, Math.floor(value))) : 1
}

export function probeRangeOptions(historyDays?: number): ProbeRangeOption[] {
  const options: ProbeRangeOption[] = [
    { key: '1h', label: '1 小时' }, { key: '6h', label: '6 小时' }, { key: '24h', label: '24 小时' },
  ]
  const days = probeHistoryDays(historyDays)
  const picks = DAY_PICKS.filter(day => day <= days)
  // A retention between the picks (e.g. 5 days) is offered as its own range, as before.
  if (days >= 2 && days < 7 && !picks.includes(days)) picks.push(days)
  for (const day of picks.sort((a, b) => a - b)) options.push({ key: `${day}d` as ProbeRange, label: `${day} 天` })
  return options
}

export function effectiveProbeRange(range: ProbeRange, options: ProbeRangeOption[]): ProbeRange {
  return options.some(option => option.key === range) ? range : '1h'
}

export function probeRangeBucketSec(range: ProbeRange): number {
  if (range === '1h') return 300
  if (range === '6h') return 600
  if (range === '24h') return 1800
  const days = Number.parseInt(range, 10)
  return days <= 3 ? 3600 : days <= 7 ? 7200 : days <= 14 ? 14400 : 21600
}

export function probeBucketLabel(seconds: number): string {
  return seconds >= 3600 ? `${seconds / 3600} 小时` : `${seconds / 60} 分钟`
}
