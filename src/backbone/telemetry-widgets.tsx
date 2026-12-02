import { useMemo } from 'react'
import { probeSeriesColor } from '../monitor/series-palette'
import type { ProbePingSeries, ProbeUnlock } from '../types'
import { primaryPing } from '../ping-groups'
import type { BackboneStation } from './backbone-model'
import { resolveStationCarrier } from './carrier-tier'

/**
 * Pick 1 canonical representative per China ISP (Telecom / Unicom / Mobile) from real `/api/probe`
 * `server.ping` arrays (which often contain 6–12 domestic + overseas + IPv6 targets).
 * Excludes IPv6 unless only IPv6 exists, and falls back to remaining primary targets if a server
 * only probes overseas endpoints (Cloudflare / Google / Telegram).
 */
export function selectTriIspPingSeries(series?: ProbePingSeries[]): ProbePingSeries[] {
  if (!series || series.length === 0) return []
  const primary = primaryPing(series)
  const picked: ProbePingSeries[] = []
  const used = new Set<ProbePingSeries>()

  const pickBy = (re: RegExp) => {
    const candidates = primary.filter((s) => !used.has(s) && re.test(`${s.isp || ''} ${s.label || ''}`))
    if (!candidates.length) return
    const healthy = candidates.find((s) => (s.buckets?.some((b) => Number.isFinite(b.ms) && b.ms > 0)) || (Number.isFinite(s.current_ms) && s.current_ms > 0))
    const chosen = healthy || candidates[0]
    picked.push(chosen)
    used.add(chosen)
  }

  pickBy(/telecom|电信|\bct\b/i)
  pickBy(/unicom|联通|\bcu\b/i)
  pickBy(/mobile|移动|\bcm\b/i)

  if (picked.length === 0) {
    return primary.slice(0, 3)
  }
  return picked
}

/** Deterministic privacy-safe codename generator (Commander Monitor style) so users can screenshot & share cleanly. */
export function displayStationName(station: BackboneStation, privacyMode: boolean, fallbackIdx = 0): string {
  if (!privacyMode) return station.shortName
  if (station.virtual) return `${station.code}-Gateway`
  const roleMap: Record<BackboneStation['category'], string> = {
    relay: 'Relay',
    residential: 'Res',
    landing: 'Edge',
    infra: 'Core',
  }
  const num = String((station.serverIndex ?? fallbackIdx) + 1).padStart(2, '0')
  return `${station.code}-${roleMap[station.category]}-${num}`
}

export function displayStationFullName(station: BackboneStation, privacyMode: boolean, fallbackIdx = 0): string {
  if (!privacyMode) return station.name
  return displayStationName(station, true, fallbackIdx)
}

export function displayChainLabel(label: string, privacyMode: boolean, idx = 0): string {
  if (!privacyMode) return label
  const flagMatch = label.match(/^([\u{1F1E6}-\u{1F1FF}]{2})/u)
  const prefix = flagMatch ? `${flagMatch[1]} ` : ''
  return `${prefix}Route-${String(idx + 1).padStart(2, '0')}`
}

/**
 * Glassmorphism v3.4 Power Search:
 * Supports space-separated AND tokens, `|` or `,` OR alternatives, `-` or `!` exclusions,
 * plus carrier routes (`CN2`, `9929`, `CMIN2`, `IEPL`), categories (`中转`, `家宽`, `落地`, `在线`, `离线`),
 * and unlock services (`gpt`, `claude`, `gemini`, `nf`, `disney`, `yt`).
 */
export function matchesPowerQuery(station: BackboneStation, rawQuery: string, isCut = false): boolean {
  const q = rawQuery.trim()
  if (!q) return true

  const profile = resolveStationCarrier(station)
  const unlocks = (station.server?.unlocks || [])
    .filter((u) => /^yes$/i.test(u.status))
    .map((u) => {
      const s = u.service.toLowerCase()
      if (s === 'openai') return 'openai gpt chatgpt'
      if (s === 'claude') return 'claude cld'
      if (s === 'gemini') return 'gemini gem'
      if (s === 'netflix') return 'netflix nf'
      if (s === 'disneyplus') return 'disneyplus disney d+'
      if (s === 'youtube_premium') return 'youtube yt'
      return s
    })
    .join(' ')

  const catWords: Record<BackboneStation['category'], string> = {
    relay: 'relay 中转 专线',
    residential: 'residential 家宽 住宅',
    landing: 'landing 落地 商宽',
    infra: 'infra 基建 主控',
  }

  const onlineWords = station.online && !isCut ? 'online 在线 up' : 'offline 离线 down fault'
  const haystack = [
    station.name,
    station.shortName,
    station.code,
    station.city,
    station.cityZh,
    station.country,
    station.providerName || '',
    station.returnRouteSummary || '',
    profile.shortTag,
    profile.longTag,
    catWords[station.category],
    onlineWords,
    unlocks,
  ]
    .join(' ')
    .toLowerCase()

  const tokens = q.toLowerCase().split(/\s+/).filter(Boolean)
  for (const token of tokens) {
    const negated = token.startsWith('-') || token.startsWith('!')
    const body = negated ? token.slice(1) : token
    if (!body) continue
    const alts = body.split(/[|,]/).filter(Boolean)
    const matched = alts.some((alt) => haystack.includes(alt))
    if (negated ? matched : !matched) return false
  }
  return true
}

/** Compute 1-hour rolling window stats across canonical tri-ISP ping series (excluding IPv6 skew). */
export function summarizeRollingPing(series?: ProbePingSeries[]): {
  avgMs: number | null
  lossPct: number
  sampleCount: number
} {
  const active = selectTriIspPingSeries(series)
  if (active.length === 0) return { avgMs: null, lossPct: 0, sampleCount: 0 }
  const msValues: number[] = []
  let lossSum = 0
  let lossCount = 0

  for (const s of active) {
    const buckets = s.buckets || []
    if (buckets.length > 0) {
      for (const b of buckets) {
        if (Number.isFinite(b.ms) && b.ms > 0) msValues.push(b.ms)
        if (Number.isFinite(b.loss)) {
          lossSum += b.loss
          lossCount++
        }
      }
    } else {
      if (Number.isFinite(s.current_ms) && s.current_ms > 0) msValues.push(s.current_ms)
      if (Number.isFinite(s.loss_pct)) {
        lossSum += s.loss_pct
        lossCount++
      }
    }
  }

  const avgMs = msValues.length > 0
    ? Math.round((msValues.reduce((a, b) => a + b, 0) / msValues.length) * 10) / 10
    : null
  const lossPct = lossCount > 0 ? Math.round((lossSum / lossCount) * 10) / 10 : 0
  return { avgMs, lossPct, sampleCount: msValues.length }
}

/** Build horizontal-tangent cubic Bezier SVG path (Glassmorphism v3.4.2 anti-overshoot smooth curve!). */
function buildHorizontalBezierPath(pts: Array<{ x: number; y: number }>): string {
  if (pts.length === 0) return ''
  if (pts.length === 1) return `M${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)} L${(pts[0].x + 8).toFixed(1)} ${pts[0].y.toFixed(1)}`
  let d = `M${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]
    const b = pts[i + 1]
    const midX = (a.x + b.x) / 2
    d += ` C${midX.toFixed(1)} ${a.y.toFixed(1)}, ${midX.toFixed(1)} ${b.y.toFixed(1)}, ${b.x.toFixed(1)} ${b.y.toFixed(1)}`
  }
  return d
}

function seriesStrokeColor(s: ProbePingSeries, idx: number): string {
  return probeSeriesColor(`${s.isp || ''} ${s.label || ''}`, idx)
}

/**
 * Glassmorphism v3.4.2 Calibrated Multi-ISP Smooth Ping Sparkline:
 * Y-axis span = max(actualSpan, 10ms, baseline * 20%), centered around median baseline
 * so 1ms noise stays calm (~8% height) while a 50ms spike clearly stands out (~57% height).
 */
export function CalibratedPingSparkline({
  series,
  width = 104,
  height = 20,
}: {
  series?: ProbePingSeries[]
  width?: number
  height?: number
}) {
  const paths = useMemo(() => {
    const selected = selectTriIspPingSeries(series)
    if (selected.length === 0) return []
    const allValid: number[] = []
    const extracted = selected.map((s, idx) => {
      const vals = (s.buckets?.length ? s.buckets.map((b) => b.ms) : [s.current_ms]).filter(
        (v) => Number.isFinite(v) && v > 0,
      )
      allValid.push(...vals)
      return { color: seriesStrokeColor(s, idx), vals }
    }).filter((item) => item.vals.length > 0)

    if (allValid.length === 0) return []
    const sorted = [...allValid].sort((a, b) => a - b)
    const baseline = sorted[Math.floor(sorted.length / 2)]
    const minV = sorted[0]
    const maxV = sorted[sorted.length - 1]
    const actualSpan = maxV - minV
    const span = Math.max(actualSpan, 10, baseline * 0.2)
    const mid = (minV + maxV) / 2
    const yMin = mid - span / 2
    const yMax = mid + span / 2
    const padY = 2.5

    return extracted.map((item) => {
      const n = item.vals.length
      const pts = item.vals.map((v, i) => {
        const x = n === 1 ? width / 2 : 1 + (i / (n - 1)) * (width - 2)
        const norm = (v - yMin) / Math.max(1, yMax - yMin)
        const y = height - padY - norm * (height - padY * 2)
        return { x, y }
      })
      return { color: item.color, d: buildHorizontalBezierPath(pts) }
    })
  }, [series, width, height])

  if (paths.length === 0) {
    return <span className="bb-spark-empty bb-mono">—</span>
  }

  return (
    <svg className="bb-cal-spark" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      {paths.map((p, i) => (
        <path
          key={i}
          d={p.d}
          fill="none"
          stroke={p.color}
          strokeWidth="1.35"
          strokeLinecap="round"
          strokeOpacity={i === 0 ? 0.92 : 0.72}
        />
      ))}
    </svg>
  )
}

const KEY_UNLOCKS: Array<{ key: string; short: string; label: string }> = [
  { key: 'openai', short: 'GPT', label: 'ChatGPT / OpenAI' },
  { key: 'claude', short: 'CLD', label: 'Claude' },
  { key: 'gemini', short: 'GEM', label: 'Gemini' },
  { key: 'netflix', short: 'NF', label: 'Netflix' },
  { key: 'disneyplus', short: 'D+', label: 'Disney+' },
  { key: 'youtube_premium', short: 'YT', label: 'YouTube' },
]

/** DStatus / Nazhua-style compact AI & Streaming unlock micro-badges powered by real controller `server.unlocks`. */
export function UnlockMicroBadges({ unlocks, compact = false }: { unlocks?: ProbeUnlock[]; compact?: boolean }) {
  if (!unlocks || unlocks.length === 0) return null
  const map = new Map(unlocks.map((u) => [u.service.toLowerCase(), u]))
  const items = KEY_UNLOCKS.map((def) => {
    const rec = map.get(def.key)
    if (!rec) return null
    const st = rec.status.toLowerCase()
    const state = st === 'yes' ? 'yes' : st === 'originals_only' || st === 'dns' ? 'partial' : 'no'
    return { ...def, state, region: rec.region }
  }).filter((x): x is NonNullable<typeof x> => x !== null)

  if (items.length === 0) return null
  const display = compact ? items.filter((x) => x.state !== 'no').slice(0, 5) : items
  if (display.length === 0) return null

  return (
    <div className="bb-unlock-row bb-mono" aria-label="AI 与流媒体解锁状态">
      {display.map((item) => (
        <span
          key={item.key}
          className={`bb-unlock-chip is-${item.state}`}
          title={`${item.label}: ${item.state === 'yes' ? '原生解锁' : item.state === 'partial' ? '仅自制/DNS' : '不可用'}${item.region ? ` (${item.region})` : ''}`}
        >
          {item.short}
        </span>
      ))}
    </div>
  )
}
