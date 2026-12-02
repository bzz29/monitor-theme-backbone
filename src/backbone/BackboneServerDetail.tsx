import { useEffect, useMemo, useState } from 'react'
import { FiberGlyph } from '../ui/FiberGlyph'
import { SERIES, probeSeriesColor } from '../monitor/series-palette'
import {
  Activity,
  ArrowDown,
  ArrowUp,
  BarChart3,
  ChevronLeft,
  ChevronRight,
  Clock,
  Cpu,
  ExternalLink,
  Globe,
  HardDrive,
  HeartPulse,
  MemoryStick,
  Network,
  Server,
  ShieldCheck,
  Wallet,
  Wifi,
  X,
} from 'lucide-react'
import type { ForwardChainData, ProbePingSeries, ProbeServer, ProbeUnlock } from '../types'
import { resolveServerGeo } from './backbone-model'
import { countryFlag, resolveCarrierProfile } from './carrier-tier'
import { classifyServer } from '../server-categories'
import { historyPingSeries, isPingAverage, pingScope, primaryPing } from '../ping-groups'
import { effectiveProbeRange, probeBucketLabel, probeRangeBucketSec, type ProbeRange } from '../probe-ranges'
import { useProbeRange } from '../use-probe-range'
import { useNetworkSpeed } from '../use-network-speed'
import { selectTriIspPingSeries } from './telemetry-widgets'
import { ProviderLogo } from '../ProviderLogo'
import { computeMonthlyTrafficCost, computeRemainingValue, formatMoney } from '../value'
import { CYCLE_LABELS, expiryTimestamp, isPermanent, monthlyPrice } from '../renewal'
import { money } from '../money'
import { formatBytes, trafficBase } from '../traffic-units'
import { useDailyTraffic } from '../monitor/use-daily'
import { NodeMeters, NodeNet, StatusPill } from '../ui/NodeCard'
import { flagOf } from '../ui/format'
import { LatencyStrip } from '../ui/LatencyStrip'
import { serverHealth } from '../server-health'
import { connectionTrendRows, systemTrendRows, type SystemSeries } from '../mini/mini-trends'
import { DailyTrafficBars } from './BackboneFleetOverview'
import { makeTranslator, readBackboneColorMode, readBackboneLang } from './backbone-i18n'

interface BackboneServerDetailProps {
  servers: ProbeServer[]
  forward?: ForwardChainData[]
  index: number
  onSelectIndex: (nextIndex: number) => void
  onClose: () => void
}

function fmtBytes(n?: number): string {
  if (n === undefined || !Number.isFinite(n) || n <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB', 'TB']
  let v = n
  let u = 0
  while (v >= 1024 && u < units.length - 1) {
    v /= 1024
    u++
  }
  return `${v >= 100 ? v.toFixed(0) : v >= 10 ? v.toFixed(1) : v.toFixed(2)} ${units[u]}`
}

function fmtUptime(sec?: number): string {
  if (!sec || sec <= 0) return '—'
  const d = Math.floor(sec / 86400)
  const h = Math.floor((sec % 86400) / 3600)
  if (d > 0) return `${d} 天 ${h} 小时`
  const m = Math.floor((sec % 3600) / 60)
  return `${h} 小时 ${m} 分`
}

/** Commander-style smooth SVG circular radial gauge ring. */
function RadialGauge({
  label,
  pct,
  primary,
  secondary,
  accent,
  icon,
}: {
  label: string
  pct: number
  primary: string
  secondary: string
  accent: string
  icon: React.ReactNode
}) {
  const clamped = Math.max(0, Math.min(100, Number.isFinite(pct) ? pct : 0))
  const r = 34
  const c = 2 * Math.PI * r
  const offset = c * (1 - clamped / 100)
  const tone = clamped >= 85 ? '#f43f5e' : clamped >= 65 ? '#f59e0b' : accent

  return (
    <div className="bsd-gauge-card">
      <div className="bsd-gauge-ring-wrap">
        <svg className="bsd-gauge-svg" width="84" height="84" viewBox="0 0 84 84">
          <circle cx="42" cy="42" r={r} fill="none" stroke="rgba(148, 163, 184, 0.14)" strokeWidth="6" />
          <circle
            cx="42"
            cy="42"
            r={r}
            fill="none"
            stroke={tone}
            strokeWidth="6"
            strokeLinecap="round"
            strokeDasharray={c}
            strokeDashoffset={offset}
            transform="rotate(-90 42 42)"
            style={{ filter: `drop-shadow(0 0 6px ${tone}80)` }}
          />
        </svg>
        <div className="bsd-gauge-center bb-mono">
          <strong>{Math.round(clamped)}</strong>
          <span>%</span>
        </div>
      </div>
      <div className="bsd-gauge-meta">
        <div className="bsd-gauge-label">
          {icon}
          <span>{label}</span>
        </div>
        <div className="bsd-gauge-primary bb-mono">{primary}</div>
        <div className="bsd-gauge-sub">{secondary}</div>
      </div>
    </div>
  )
}

function buildHorizontalBezier(pts: Array<{ x: number; y: number }>): string {
  if (pts.length === 0) return ''
  if (pts.length === 1) return `M${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`
  let d = `M${pts[0].x.toFixed(1)} ${pts[0].y.toFixed(1)}`
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i]
    const b = pts[i + 1]
    const mx = (a.x + b.x) / 2
    d += ` C${mx.toFixed(1)} ${a.y.toFixed(1)}, ${mx.toFixed(1)} ${b.y.toFixed(1)}, ${b.x.toFixed(1)} ${b.y.toFixed(1)}`
  }
  return d
}

function buildSegmentedBezier(pts: Array<{ x: number; y: number; valid: boolean }>): { line: string; area: string; bottomY?: number } {
  const segs: Array<Array<{ x: number; y: number }>> = []
  let cur: Array<{ x: number; y: number }> = []
  for (const pt of pts) {
    if (pt.valid) {
      cur.push({ x: pt.x, y: pt.y })
    } else if (cur.length) {
      segs.push(cur)
      cur = []
    }
  }
  if (cur.length) segs.push(cur)
  if (!segs.length) return { line: '', area: '' }

  const lineParts = segs.map((seg) => buildHorizontalBezier(seg))
  return { line: lineParts.join(' '), area: '' }
}

function formatTs(ts: number, multiDay: boolean): string {
  const d = new Date(ts * 1000)
  const mm = String(d.getMonth() + 1).padStart(2, '0')
  const dd = String(d.getDate()).padStart(2, '0')
  const hh = String(d.getHours()).padStart(2, '0')
  const mi = String(d.getMinutes()).padStart(2, '0')
  return multiDay ? `${mm}-${dd} ${hh}:${mi}` : `${hh}:${mi}`
}

function percentile(sorted: number[], p: number): number {
  if (!sorted.length) return 0
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * p)))
  return sorted[idx]
}

interface SeriesHistoryPayload {
  success: boolean
  generated_at?: number
  bucket_sec?: number
  series?: ProbePingSeries
  all_series?: ProbePingSeries[]
}

function seriesColor(s: ProbePingSeries, idx: number): { stroke: string; name: string } {
  const hint = `${s.isp || ''} ${s.label || ''}`
  return { stroke: probeSeriesColor(hint, idx), name: s.label || `线路 ${idx + 1}` }
}

/** True when Unix timestamp (seconds) falls inside China evening peak (20:00–23:30 UTC+8). */
function isBeijingEveningPeak(ts: number): boolean {
  const secInDay = ((ts + 8 * 3600) % 86400 + 86400) % 86400
  return secInDay >= 20 * 3600 && secInDay < 23.5 * 3600
}

function classifyRouteGrade(peakDeltaMs: number | null, peakLossPct: number, overallLossPct: number, slaPct: number): {
  label: string
  tone: 'ok' | 'warn' | 'down'
  hint: string
} {
  const refLoss = peakDeltaMs !== null ? Math.max(peakLossPct, overallLossPct) : overallLossPct
  if (slaPct < 96 || refLoss >= 4 || (peakDeltaMs !== null && peakDeltaMs >= 45)) {
    return { label: '严重拥堵', tone: 'down', hint: '高丢包或严重拥堵' }
  }
  if (slaPct < 99 || refLoss >= 1 || (peakDeltaMs !== null && peakDeltaMs >= 18)) {
    return { label: '轻度拥堵', tone: 'warn', hint: '晚高峰延迟/丢包抬头' }
  }
  if (refLoss <= 0.25 && (peakDeltaMs === null || peakDeltaMs <= 8)) {
    return { label: '非常稳定', tone: 'ok', hint: '全天低抖动几乎零丢包' }
  }
  return { label: '良好可用', tone: 'ok', hint: '晚高峰轻微波动' }
}

/**
 * Unified SmokePing / Grafana-style Multi-ISP Diagnostic Chart powered by native `/api/series`:
 * - Latency Bezier curves (left axis, ms) + Packet-Loss crimson bars (right axis, %) on the SAME timeline
 * - Automatic 20:00–23:30 UTC+8 evening-peak amber bands
 * - Instant Off-Peak vs Evening-Peak delta comparison + route quality grade
 * - Click any carrier row to solo/compare
 */
function MultiIspLatencyChart({
  serverIndex,
  fallbackSeries,
  isLandingOrRes = false,
}: {
  serverIndex: number
  fallbackSeries?: ProbePingSeries[]
  isLandingOrRes?: boolean
}) {
  const { options, historyDays } = useProbeRange()
  const [pickedRange, setPickedRange] = useState<ProbeRange>('24h')
  const range = effectiveProbeRange(pickedRange, options)
  const [scope, setScope] = useState<'tri' | 'intl' | 'all'>('tri')
  const [soloIdx, setSoloIdx] = useState<number | null>(null)
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const [history, setHistory] = useState<{
    loading: boolean
    error: boolean
    range: ProbeRange
    series?: ProbePingSeries[]
    generatedAt: number
    bucketSec: number
  }>(() => ({
    loading: true,
    error: false,
    range,
    generatedAt: Math.floor(Date.now() / 1000),
    bucketSec: probeRangeBucketSec(range),
  }))

  useEffect(() => {
    const controller = new AbortController()
    setHistory((prev) => ({ ...prev, loading: true, error: false, range }))
    void fetch(`/api/series?server=${serverIndex}&range=${range}&all=1`, {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        const payload = (await res.json()) as SeriesHistoryPayload
        if (!payload.success) throw new Error('Series unavailable')
        const merged = historyPingSeries(payload.series, payload.all_series).filter(
          (item) => !isPingAverage(item.key || ''),
        )
        if (!controller.signal.aborted) {
          setHistory({
            loading: false,
            error: false,
            range,
            series: merged.length ? merged : undefined,
            generatedAt: payload.generated_at ?? Math.floor(Date.now() / 1000),
            bucketSec: payload.bucket_sec && payload.bucket_sec > 0 ? payload.bucket_sec : probeRangeBucketSec(range),
          })
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setHistory((prev) => ({
            ...prev,
            loading: false,
            error: true,
            range,
            series: undefined,
            generatedAt: Math.floor(Date.now() / 1000),
            bucketSec: 300,
          }))
        }
      })
    return () => controller.abort()
  }, [serverIndex, range])

  const activeSource = history.series && history.series.length > 0 ? history.series : (fallbackSeries || [])
  const primary = useMemo(() => primaryPing(activeSource), [activeSource])
  const intlList = useMemo(() => primary.filter((s) => pingScope(s) === 'intl'), [primary])
  const list = useMemo(() => {
    if (scope === 'intl' && intlList.length > 0) return intlList.slice(0, 6)
    if (scope === 'all') return primary.slice(0, 8)
    return selectTriIspPingSeries(activeSource)
  }, [scope, intlList, primary, activeSource])
  const showScopeSwitch = primary.length > 3 || intlList.length > 0
  const multiDay = range.endsWith('d')
  const effectiveBucketSec = history.series ? history.bucketSec : 150
  const activeSolo = soloIdx !== null && soloIdx < list.length ? soloIdx : null

  const chart = useMemo(() => {
    if (list.length === 0) return null
    const allMs: number[] = []
    let maxLossAll = 0
    let maxLen = 0
    for (const s of list) {
      maxLen = Math.max(maxLen, s.buckets?.length || 1)
    }

    const endTs = history.generatedAt - (history.generatedAt % effectiveBucketSec)
    const bucketTimestamps = Array.from({ length: maxLen }, (_, i) => endTs - (maxLen - 1 - i) * effectiveBucketSec)
    const bucketIsPeak = bucketTimestamps.map((ts) => isBeijingEveningPeak(ts))

    const parsed = list.map((s, idx) => {
      const { stroke, name } = seriesColor(s, idx)
      const buckets = s.buckets?.length ? s.buckets : [{ ms: s.current_ms, loss: s.loss_pct }]
      const offset = maxLen - buckets.length
      const validMs: number[] = []
      const offPeakMs: number[] = []
      const peakMs: number[] = []
      let offPeakLossSum = 0
      let offPeakLossCnt = 0
      let peakLossSum = 0
      let peakLossCnt = 0
      let lossSum = 0
      let lossCnt = 0
      let lossEvents = 0
      let upBuckets = 0

      buckets.forEach((b, i) => {
        const gIdx = offset + i
        const isPeak = bucketIsPeak[gIdx] ?? false
        const okMs = Number.isFinite(b.ms) && b.ms > 0
        if (okMs) {
          validMs.push(b.ms)
          if (isPeak) peakMs.push(b.ms)
          else offPeakMs.push(b.ms)
        }
        const hasLoss = Number.isFinite(b.loss) && b.loss >= 0
        const lossVal = hasLoss ? b.loss : (okMs ? 0 : 100)
        if (lossVal > maxLossAll) maxLossAll = lossVal
        if (hasLoss) {
          lossSum += b.loss
          lossCnt++
          if (isPeak) {
            peakLossSum += b.loss
            peakLossCnt++
          } else {
            offPeakLossSum += b.loss
            offPeakLossCnt++
          }
        }
        if (lossVal > 0) lossEvents++
        if (okMs && lossVal < 50) upBuckets++
      })

      if (activeSolo === null || activeSolo === idx) {
        allMs.push(...validMs)
      }

      const sorted = [...validMs].sort((a, b) => a - b)
      const avg = validMs.length ? validMs.reduce((a, b) => a + b, 0) / validMs.length : 0
      const p50 = percentile(sorted, 0.5)
      const p95 = percentile(sorted, 0.95)
      const max = sorted.length ? sorted[sorted.length - 1] : 0
      const variance = validMs.length > 1
        ? validMs.reduce((acc, v) => acc + (v - avg) * (v - avg), 0) / validMs.length
        : 0
      const jitter = Math.sqrt(variance)
      const offPeakAvg = offPeakMs.length ? offPeakMs.reduce((a, b) => a + b, 0) / offPeakMs.length : null
      const peakAvg = peakMs.length ? peakMs.reduce((a, b) => a + b, 0) / peakMs.length : null
      const peakDelta = offPeakAvg !== null && peakAvg !== null ? peakAvg - offPeakAvg : null
      const avgLoss = lossCnt ? lossSum / lossCnt : (s.loss_pct || 0)
      const offPeakLoss = offPeakLossCnt ? offPeakLossSum / offPeakLossCnt : 0
      const peakLoss = peakLossCnt ? peakLossSum / peakLossCnt : 0
      const uptimePct = buckets.length ? (upBuckets / buckets.length) * 100 : (s.current_ms > 0 ? 100 : 0)

      return {
        raw: s, stroke, name, buckets, offset, avg, p50, p95, max, jitter,
        offPeakAvg, peakAvg, peakDelta, avgLoss, offPeakLoss, peakLoss, lossEvents, uptimePct,
      }
    })

    if (allMs.length === 0) return null

    const W = 600
    const H = 194
    const padL = 42
    const padR = 34
    const padT = 16
    const padB = 26
    const plotW = W - padL - padR
    const plotH = H - padT - padB

    const sortedAll = [...allMs].sort((a, b) => a - b)
    const baseline = percentile(sortedAll, 0.5)
    const minV = sortedAll[0] ?? 0
    const maxV = sortedAll[sortedAll.length - 1] ?? 100
    const span = Math.max(maxV - minV, 12, baseline * 0.24)
    const mid = (minV + maxV) / 2
    // Reserve bottom ~14% breathing room so latency line sits cleanly above small loss bars
    const yMin = Math.max(0, mid - span * 0.62)
    const yMax = yMin + span * 1.12

    const lossAxisMax = Math.min(100, Math.max(10, Math.ceil((maxLossAll * 1.2) / 5) * 5))
    const lossMaxBarH = plotH * 0.42

    // Compute contiguous evening-peak shading bands (20:00–23:30 UTC+8)
    const peakBands: Array<{ x1: number; x2: number; midX: number }> = []
    let bandStart: number | null = null
    const xForIndex = (gi: number) => padL + (maxLen <= 1 ? plotW / 2 : (gi / (maxLen - 1)) * plotW)
    const halfStep = maxLen > 1 ? plotW / (2 * (maxLen - 1)) : 8
    for (let i = 0; i <= maxLen; i++) {
      const active = i < maxLen && bucketIsPeak[i]
      if (active && bandStart === null) {
        bandStart = i
      } else if (!active && bandStart !== null) {
        const x1 = Math.max(padL, xForIndex(bandStart) - halfStep)
        const x2 = Math.min(padL + plotW, xForIndex(i - 1) + halfStep)
        peakBands.push({ x1, x2, midX: (x1 + x2) / 2 })
        bandStart = null
      }
    }

    const curves = parsed.map((p) => {
      const pts = p.buckets.map((b, i) => {
        const globalIdx = p.offset + i
        const x = xForIndex(globalIdx)
        const valid = Number.isFinite(b.ms) && b.ms > 0
        const v = valid ? b.ms : yMin
        const y = padT + plotH - ((v - yMin) / Math.max(0.01, yMax - yMin)) * plotH
        return { x, y, ms: b.ms, loss: b.loss, valid, ts: bucketTimestamps[globalIdx] ?? endTs }
      })
      const { line } = buildSegmentedBezier(pts)
      const validPts = pts.filter((pt) => pt.valid)
      const area = validPts.length > 1
        ? `${buildHorizontalBezier(validPts)} L${validPts[validPts.length - 1].x.toFixed(1)} ${(padT + plotH).toFixed(1)} L${validPts[0].x.toFixed(1)} ${(padT + plotH).toFixed(1)} Z`
        : ''

      // Build up to 36 full-window aggregated timeline slots
      const slotCount = Math.min(36, p.buckets.length)
      const slots = Array.from({ length: slotCount }, (_, si) => {
        const start = Math.floor((si * p.buckets.length) / slotCount)
        const end = Math.max(start + 1, Math.floor(((si + 1) * p.buckets.length) / slotCount))
        const slice = p.buckets.slice(start, end)
        const okMs = slice.map((b) => b.ms).filter((v) => Number.isFinite(v) && v > 0)
        const sliceAvgMs = okMs.length ? okMs.reduce((a, b) => a + b, 0) / okMs.length : 0
        const sliceMaxLoss = slice.reduce((m, b) => Math.max(m, Number.isFinite(b.loss) && b.loss >= 0 ? b.loss : (b.ms <= 0 ? 100 : 0)), 0)
        const sliceAvgLoss = slice.reduce((acc, b) => acc + (Number.isFinite(b.loss) && b.loss >= 0 ? b.loss : 0), 0) / Math.max(1, slice.length)
        const hasDown = okMs.length === 0 || sliceMaxLoss >= 25
        const hasWarn = !hasDown && (sliceMaxLoss > 0 || (p.p50 > 0 && sliceAvgMs > p.p50 * 1.35 + 6))
        const tsStart = bucketTimestamps[p.offset + start] ?? endTs
        const tsEnd = bucketTimestamps[Math.min(maxLen - 1, p.offset + end - 1)] ?? endTs
        return {
          cls: hasDown ? 'is-down' : hasWarn ? 'is-warn' : 'is-ok',
          avgMs: sliceAvgMs,
          avgLoss: sliceAvgLoss,
          label: start === end - 1
            ? formatTs(tsStart, multiDay)
            : `${formatTs(tsStart, multiDay)} ~ ${formatTs(tsEnd, false)}`,
        }
      })

      return { ...p, pts, line, area, slots }
    })

    // Build overlaid packet-loss crimson bars (per bucket across active/soloed carriers)
    const activeCurves = activeSolo !== null ? [curves[activeSolo]] : curves
    const barW = Math.max(2.5, Math.min(9, (plotW / Math.max(1, maxLen)) * 0.62))
    const lossBars = Array.from({ length: maxLen }, (_, gi) => {
      let maxL = 0
      for (const c of activeCurves) {
        const li = gi - c.offset
        const b = c.buckets[li]
        if (!b) continue
        const lv = Number.isFinite(b.loss) && b.loss >= 0 ? b.loss : (b.ms <= 0 ? 100 : 0)
        if (lv > maxL) maxL = lv
      }
      if (maxL <= 0) return null
      const h = Math.max(3, (Math.min(lossAxisMax, maxL) / lossAxisMax) * lossMaxBarH)
      return {
        gi,
        x: xForIndex(gi) - barW / 2,
        y: padT + plotH - h,
        w: barW,
        h,
        loss: maxL,
      }
    }).filter((b): b is NonNullable<typeof b> => b !== null)

    const ticks = [yMax, (yMax + yMin) / 2, yMin].map((v) => ({
      label: `${Math.round(v)}`,
      y: padT + plotH - ((v - yMin) / Math.max(0.01, yMax - yMin)) * plotH,
    }))

    const xTickIndices = maxLen <= 1
      ? [0]
      : [...new Set([0, Math.floor((maxLen - 1) / 3), Math.floor(((maxLen - 1) * 2) / 3), maxLen - 1])]
    const xTicks = xTickIndices.map((idx) => ({
      x: xForIndex(idx),
      label: formatTs(bucketTimestamps[idx] ?? endTs, multiDay),
    }))

    // Compute Off-Peak vs Evening-Peak aggregated summary across activeCurves
    const offPeakVals = activeCurves.map((c) => c.offPeakAvg).filter((v): v is number => v !== null)
    const peakVals = activeCurves.map((c) => c.peakAvg).filter((v): v is number => v !== null)
    const offPeakAvg = offPeakVals.length ? offPeakVals.reduce((a, b) => a + b, 0) / offPeakVals.length : null
    const peakAvg = peakVals.length ? peakVals.reduce((a, b) => a + b, 0) / peakVals.length : null
    const peakDelta = offPeakAvg !== null && peakAvg !== null ? peakAvg - offPeakAvg : null
    const offPeakLoss = activeCurves.reduce((a, c) => a + c.offPeakLoss, 0) / Math.max(1, activeCurves.length)
    const peakLoss = activeCurves.reduce((a, c) => a + c.peakLoss, 0) / Math.max(1, activeCurves.length)
    const overallP95 = percentile(sortedAll, 0.95)
    const overallJitter = activeCurves.reduce((a, c) => a + c.jitter, 0) / Math.max(1, activeCurves.length)
    const overallLoss = activeCurves.reduce((a, c) => a + c.avgLoss, 0) / Math.max(1, activeCurves.length)
    const overallSla = activeCurves.reduce((a, c) => a + c.uptimePct, 0) / Math.max(1, activeCurves.length)
    const hasPeakCoverage = peakVals.length > 0
    const grade = classifyRouteGrade(peakDelta, peakLoss, overallLoss, overallSla)

    return {
      W, H, padL, padR, padT, padB, plotW, plotH, maxLen, curves, ticks, xTicks,
      bucketTimestamps, bucketIsPeak, peakBands, lossBars, lossAxisMax, lossMaxBarH,
      summary: {
        offPeakAvg, peakAvg, peakDelta, offPeakLoss, peakLoss, hasPeakCoverage,
        overallP95, overallJitter, overallLoss, overallSla, grade,
      },
    }
  }, [list, history.generatedAt, effectiveBucketSec, multiDay, activeSolo])

  const rangeLabel = options.find((o) => o.key === range)?.label || range

  return (
    <div className="bsd-latency-box">
      {/* Top Controls: Time Range (1h/6h/24h/3d/7d) + Target Scope */}
      <div className="bsd-lt-controls">
        <div className="bsd-range-pills bb-mono" role="group" aria-label="统计时间范围">
          {options.map((opt) => (
            <button
              key={opt.key}
              type="button"
              className={range === opt.key ? 'is-active' : ''}
              onClick={() => {
                setPickedRange(opt.key)
                setHoverIdx(null)
              }}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="bsd-lt-right-ctrls">
          <div className="bsd-inline-legend bb-mono" aria-hidden="true">
            <span><i className="leg-line" />延迟</span>
            <span><i className="leg-bar" />丢包</span>
            <span><i className="leg-peak" />晚高峰</span>
          </div>

          {showScopeSwitch && (
            <div className="bsd-scope-switch bb-mono" role="tablist" aria-label="延迟分组">
              <button type="button" className={scope === 'tri' ? 'is-active' : ''} onClick={() => { setScope('tri'); setSoloIdx(null) }}>三网</button>
              {intlList.length > 0 && (
                <button type="button" className={scope === 'intl' ? 'is-active' : ''} onClick={() => { setScope('intl'); setSoloIdx(null) }}>海外</button>
              )}
              <button type="button" className={scope === 'all' ? 'is-active' : ''} onClick={() => { setScope('all'); setSoloIdx(null) }}>全部({primary.length})</button>
            </div>
          )}
        </div>
      </div>

      {/* Off-Peak vs Evening-Peak Instant Estimation Ribbon */}
      {chart && (
        <div className="bsd-lt-kpis bb-mono">
          <div className="bsd-lt-kpi">
            <span>平时（非高峰）</span>
            <strong>{chart.summary.offPeakAvg !== null ? `${chart.summary.offPeakAvg.toFixed(1)} ms` : '—'}</strong>
            <em>丢包 {chart.summary.offPeakLoss.toFixed(2)}%</em>
          </div>

          <div className="bsd-lt-kpi is-peak-card">
            <span>晚高峰 20:00–23:30</span>
            {chart.summary.hasPeakCoverage && chart.summary.peakAvg !== null ? (
              <>
                <strong
                  className={
                    (chart.summary.peakDelta ?? 0) >= 25 || chart.summary.peakLoss >= 2
                      ? 'is-down'
                      : (chart.summary.peakDelta ?? 0) >= 10 || chart.summary.peakLoss >= 0.5
                        ? 'is-warn'
                        : 'is-ok'
                  }
                >
                  {chart.summary.peakAvg.toFixed(1)} ms
                  {chart.summary.peakDelta !== null && (
                    <small> ({chart.summary.peakDelta >= 0 ? '+' : ''}{chart.summary.peakDelta.toFixed(1)})</small>
                  )}
                </strong>
                <em>高峰丢包 {chart.summary.peakLoss.toFixed(2)}%</em>
              </>
            ) : (
              <>
                <strong className="is-muted">未覆盖</strong>
                <em>切 24h / 7d 看晚高峰</em>
              </>
            )}
          </div>

          <div className="bsd-lt-kpi">
            <span>P95 / 抖动</span>
            <strong>{chart.summary.overallP95.toFixed(1)} ms</strong>
            <em>±{chart.summary.overallJitter.toFixed(1)} ms · {probeBucketLabel(effectiveBucketSec)}</em>
          </div>

          <div className="bsd-lt-kpi">
            <span>{isLandingOrRes ? '落地/家宽定位' : `${rangeLabel}综合评估`}</span>
            {isLandingOrRes ? (
              <>
                <strong className="is-ok">走中转落地</strong>
                <em>防封 IP/QoS · 仅作探测参考</em>
              </>
            ) : (
              <>
                <strong className={`is-${chart.summary.grade.tone}`}>{chart.summary.grade.label}</strong>
                <em>可用 {chart.summary.overallSla.toFixed(1)}% · 丢包 {chart.summary.overallLoss.toFixed(2)}%</em>
              </>
            )}
          </div>
        </div>
      )}

      {!chart ? (
        <div className="bsd-empty-chart">
          <Wifi size={18} />
          <span>{history.loading ? '正在加载历史统计数据…' : '当前节点暂无延迟历史样本'}</span>
        </div>
      ) : (
        <>
          <div className="bsd-chart-wrap">
            {history.loading && <span className="bsd-chart-badge bb-mono">同步 {rangeLabel} 历史…</span>}
            {!history.loading && history.error && (
              <span className="bsd-chart-badge is-warn bb-mono">主控历史暂不可用 · 显示最近快照</span>
            )}
            <svg
              className="bsd-chart-svg"
              viewBox={`0 0 ${chart.W} ${chart.H}`}
              onMouseMove={(e) => {
                const rect = e.currentTarget.getBoundingClientRect()
                const rx = ((e.clientX - rect.left) / rect.width) * chart.W
                const norm = Math.max(0, Math.min(1, (rx - chart.padL) / Math.max(1, chart.plotW)))
                setHoverIdx(Math.round(norm * Math.max(0, chart.maxLen - 1)))
              }}
              onMouseLeave={() => setHoverIdx(null)}
            >
              <defs>
                {chart.curves.map((c, idx) => (
                  <linearGradient key={idx} id={`bsd-grad-unified-${idx}`} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={c.stroke} stopOpacity="0.2" />
                    <stop offset="100%" stopColor={c.stroke} stopOpacity="0.0" />
                  </linearGradient>
                ))}
              </defs>

              {/* Daily Evening Peak (20:00–23:30 UTC+8) Warm Amber Shading Bands */}
              {chart.peakBands.map((band, bi) => (
                <g key={bi}>
                  <rect
                    x={band.x1}
                    y={chart.padT}
                    width={Math.max(4, band.x2 - band.x1)}
                    height={chart.plotH}
                    fill="rgba(245, 158, 11, 0.085)"
                  />
                  <line
                    x1={band.x1}
                    y1={chart.padT}
                    x2={band.x1}
                    y2={chart.padT + chart.plotH}
                    stroke="rgba(245, 158, 11, 0.22)"
                    strokeDasharray="2 3"
                    strokeWidth="0.8"
                  />
                  <line
                    x1={band.x2}
                    y1={chart.padT}
                    x2={band.x2}
                    y2={chart.padT + chart.plotH}
                    stroke="rgba(245, 158, 11, 0.22)"
                    strokeDasharray="2 3"
                    strokeWidth="0.8"
                  />
                  {band.x2 - band.x1 >= 34 && (
                    <text
                      x={band.midX}
                      y={chart.padT - 4}
                      textAnchor="middle"
                      fill="rgba(252, 211, 77, 0.78)"
                      fontSize="8.5"
                      fontFamily="JetBrains Mono, ui-monospace, monospace"
                    >
                      晚高峰
                    </text>
                  )}
                </g>
              ))}

              {/* Calibrated Horizontal Gridlines (Left Y-axis: Latency ms) */}
              {chart.ticks.map((tk, i) => (
                <g key={i}>
                  <line
                    x1={chart.padL}
                    y1={tk.y}
                    x2={chart.W - chart.padR}
                    y2={tk.y}
                    stroke="rgba(148, 163, 184, 0.13)"
                    strokeDasharray="3 4"
                    strokeWidth="1"
                  />
                  <text
                    x={chart.padL - 6}
                    y={tk.y + 3.5}
                    textAnchor="end"
                    fill="rgba(148, 163, 184, 0.74)"
                    fontSize="9.5"
                    fontFamily="JetBrains Mono, ui-monospace, monospace"
                  >
                    {tk.label}
                  </text>
                </g>
              ))}

              {/* Right Y-axis Reference Labels (Packet Loss %) */}
              <text
                x={chart.W - chart.padR + 5}
                y={chart.padT + chart.plotH - chart.lossMaxBarH + 4}
                textAnchor="start"
                fill="rgba(251, 113, 133, 0.72)"
                fontSize="8.5"
                fontFamily="JetBrains Mono, ui-monospace, monospace"
              >
                {chart.lossAxisMax}%
              </text>
              <text
                x={chart.W - chart.padR + 5}
                y={chart.padT + chart.plotH + 3}
                textAnchor="start"
                fill="rgba(251, 113, 133, 0.45)"
                fontSize="8.5"
                fontFamily="JetBrains Mono, ui-monospace, monospace"
              >
                0%
              </text>

              {/* Overlaid Crimson Packet-Loss Bars at Chart Baseline */}
              {chart.lossBars.map((bar) => (
                <rect
                  key={bar.gi}
                  x={bar.x}
                  y={bar.y}
                  width={bar.w}
                  height={bar.h}
                  rx="1.2"
                  fill={bar.loss >= 10 ? 'rgba(244, 63, 94, 0.78)' : 'rgba(251, 113, 133, 0.54)'}
                />
              ))}

              {/* X-Axis Real Time Labels */}
              {chart.xTicks.map((xt, i) => (
                <text
                  key={i}
                  x={xt.x}
                  y={chart.H - 6}
                  textAnchor={i === 0 ? 'start' : i === chart.xTicks.length - 1 ? 'end' : 'middle'}
                  fill="rgba(148, 163, 184, 0.65)"
                  fontSize="9.5"
                  fontFamily="JetBrains Mono, ui-monospace, monospace"
                >
                  {xt.label}
                </text>
              ))}

              {/* Smooth Cubic Bezier Latency Curves */}
              {chart.curves.map((c, idx) => {
                const dimmed = activeSolo !== null && activeSolo !== idx
                return (
                  <g key={idx} opacity={dimmed ? 0.14 : 1}>
                    {c.area && !dimmed && <path d={c.area} fill={`url(#bsd-grad-unified-${idx})`} />}
                    {c.line && <path d={c.line} fill="none" stroke={c.stroke} strokeWidth={activeSolo === idx ? '2.3' : '1.85'} strokeLinecap="round" />}
                  </g>
                )
              })}

              {/* Hover Crosshair & Luminous Dots */}
              {hoverIdx !== null && (
                <g pointerEvents="none">
                  <line
                    x1={chart.padL + (chart.maxLen <= 1 ? chart.plotW / 2 : (hoverIdx / (chart.maxLen - 1)) * chart.plotW)}
                    y1={chart.padT}
                    x2={chart.padL + (chart.maxLen <= 1 ? chart.plotW / 2 : (hoverIdx / (chart.maxLen - 1)) * chart.plotW)}
                    y2={chart.padT + chart.plotH}
                    stroke="rgba(226, 232, 240, 0.38)"
                    strokeWidth="1"
                  />
                  {chart.curves.map((c, idx) => {
                    if (activeSolo !== null && activeSolo !== idx) return null
                    const localIdx = hoverIdx - c.offset
                    const pt = c.pts[localIdx]
                    if (!pt || !pt.valid) return null
                    return <circle key={idx} cx={pt.x} cy={pt.y} r="3.6" fill={c.stroke} stroke="#070d18" strokeWidth="1.5" />
                  })}
                </g>
              )}
            </svg>

            {hoverIdx !== null && (
              <div className="bsd-chart-tip bb-mono">
                <span className="bsd-tip-time">
                  {formatTs(chart.bucketTimestamps[hoverIdx] ?? history.generatedAt, true)}
                  {chart.bucketIsPeak[hoverIdx] && <em className="is-peak-tag">晚高峰</em>}
                </span>
                {chart.curves.map((c, idx) => {
                  if (activeSolo !== null && activeSolo !== idx) return null
                  const localIdx = hoverIdx - c.offset
                  const pt = c.pts[localIdx]
                  if (!pt) return null
                  return (
                    <span key={idx}>
                      <i style={{ background: c.stroke }} />
                      {c.name}{' '}
                      <b>{pt.ms > 0 ? `${pt.ms.toFixed(1)}ms` : '超时'}</b>
                      <em className={Number.isFinite(pt.loss) && pt.loss > 0 ? 'is-loss' : 'is-zero-loss'}>
                        {Number.isFinite(pt.loss) && pt.loss > 0 ? ` ${pt.loss.toFixed(1)}%丢` : ' 0%丢'}
                      </em>
                    </span>
                  )
                })}
              </div>
            )}
          </div>

          {/* Per-Carrier Long-Term Stats (Click Row to Solo) + 36-Slot Full-Window Status Strips */}
          <div className="bsd-carrier-rows">
            {chart.curves.map((c, idx) => {
              const isSolo = activeSolo === idx
              const isDim = activeSolo !== null && !isSolo
              return (
                <div
                  key={idx}
                  className={`bsd-carrier-row is-clickable ${isSolo ? 'is-solo' : ''} ${isDim ? 'is-dim' : ''}`}
                  onClick={() => setSoloIdx(isSolo ? null : idx)}
                  title={isSolo ? '点击恢复全部运营商对比' : `点击单独聚焦 ${c.name} 延迟与丢包`}
                >
                  <div className="bsd-cr-head bb-mono">
                    <span className="bsd-cr-name">
                      <i style={{ background: c.stroke }} />
                      {c.name}
                    </span>
                    <span className="bsd-cr-metrics">
                      {c.offPeakAvg !== null && c.peakAvg !== null ? (
                        <b title="平时均值 → 晚高峰均值">
                          平{c.offPeakAvg.toFixed(0)}→峰{c.peakAvg.toFixed(0)}ms
                          {c.peakDelta !== null && (
                            <span className={c.peakDelta >= 20 ? 'is-down' : c.peakDelta >= 8 ? 'is-warn' : 'is-ok'}>
                              ({c.peakDelta >= 0 ? '+' : ''}{c.peakDelta.toFixed(0)})
                            </span>
                          )}
                        </b>
                      ) : (
                        <b>均 {c.avg > 0 ? `${c.avg.toFixed(1)}` : '—'}ms</b>
                      )}
                      <em title="95% 高分位">P95 {c.p95.toFixed(1)}</em>
                      <em title="标准差抖动">±{c.jitter.toFixed(1)}</em>
                      <em className={c.avgLoss >= 2 ? 'is-down' : c.avgLoss > 0.2 ? 'is-warn' : ''}>
                        丢 {c.avgLoss.toFixed(2)}%
                      </em>
                      <em className={c.uptimePct >= 99.5 ? 'is-ok' : c.uptimePct >= 97 ? 'is-warn' : 'is-down'}>
                        {c.uptimePct.toFixed(1)}%
                      </em>
                    </span>
                  </div>
                  <div className="bsd-24-strip" aria-hidden="true">
                    {c.slots.map((sl, bi) => (
                      <i
                        key={bi}
                        className={sl.cls}
                        title={`${sl.label} · 均 ${sl.avgMs > 0 ? `${sl.avgMs.toFixed(1)} ms` : '超时'} · 丢包 ${sl.avgLoss.toFixed(1)}%`}
                      />
                    ))}
                  </div>
                </div>
              )
            })}
          </div>

          <div className="bsd-lt-foot bb-mono">
            <span>点击任意运营商行可单独聚焦 · 主控最长保留 {historyDays} 天</span>
            <span>左轴 延迟(ms) / 右轴 丢包(%)</span>
          </div>
        </>
      )}
    </div>
  )
}

const SERVICE_META: Record<string, { label: string; group: 'ai' | 'stream' }> = {
  openai: { label: 'ChatGPT / OpenAI', group: 'ai' },
  claude: { label: 'Claude', group: 'ai' },
  gemini: { label: 'Gemini', group: 'ai' },
  netflix: { label: 'Netflix', group: 'stream' },
  disneyplus: { label: 'Disney+', group: 'stream' },
  youtube_premium: { label: 'YouTube Premium', group: 'stream' },
  prime_video: { label: 'Prime Video', group: 'stream' },
  dazn: { label: 'DAZN', group: 'stream' },
  apple: { label: 'Apple', group: 'stream' },
  steam: { label: 'Steam', group: 'stream' },
  tvb_anywhere: { label: 'TVB', group: 'stream' },
  iqiyi: { label: 'iQIYI', group: 'stream' },
}

function UnlockMatrix({ unlocks }: { unlocks?: ProbeUnlock[] }) {
  if (!unlocks || unlocks.length === 0) {
    return <div className="bsd-empty-inline">暂未上报 AI / 流媒体解锁检测数据</div>
  }
  const items = unlocks
    .filter((u) => SERVICE_META[u.service.toLowerCase()])
    .map((u) => {
      const meta = SERVICE_META[u.service.toLowerCase()]
      const st = u.status.toLowerCase()
      const state = st === 'yes' ? 'yes' : st === 'originals_only' || st === 'dns' ? 'partial' : 'no'
      const stateText = state === 'yes' ? (u.region ? `原生 · ${u.region}` : '原生解锁') : state === 'partial' ? '仅自制 / DNS' : '不支持'
      return { key: u.service, label: meta.label, group: meta.group, state, stateText }
    })
    .sort((a, b) => Number(a.group !== 'ai') - Number(b.group !== 'ai'))

  if (items.length === 0) return <div className="bsd-empty-inline">暂无已识别服务解锁记录</div>

  return (
    <div className="bsd-unlock-grid">
      {items.map((item) => (
        <div key={item.key} className={`bsd-unlock-tile is-${item.state}`}>
          <span className="bsd-ut-dot" />
          <div className="bsd-ut-text">
            <strong>{item.label}</strong>
            <span className="bb-mono">{item.stateText}</span>
          </div>
        </div>
      ))}
    </div>
  )
}

/**
 * 每日上下行流量。monitor 只公开当天的计数，所以按历史网速推算最近 30 天（/api/daily，
 * 见 src/monitor/client.ts），推算结果到达前先显示实时数据里已有的天数。
 */
function NodeDailyTraffic({ index, server, title, lang }: { index: number; server: ProbeServer; title: string; lang: 'zh' | 'en' }) {
  const rebuilt = useDailyTraffic(index)
  const rows = rebuilt ?? server.daily_traffic ?? []
  if (rows.length === 0) return null
  return (
    <div className="bsd-panel">
      <div className="bsd-panel-head">
        <div className="bsd-panel-title">
          <BarChart3 size={14} />
          <h3>{title}</h3>
        </div>
        <span className="bsd-panel-sub bb-mono">
          {rows.length} {lang === 'en' ? 'days' : '天'}
        </span>
      </div>
      <DailyTrafficBars rows={rows} estimated={!!rebuilt || server.daily_traffic_estimated} base={trafficBase(server)} />
    </div>
  )
}

/** Interactive System Load & TCP/UDP Connections History Chart powered by `/api/series?metric=system` */
function SystemLoadHistoryChart({ serverIndex, lang }: { serverIndex: number; lang: 'zh' | 'en' }) {
  const t = makeTranslator(lang)
  const { options } = useProbeRange()
  const [pickedRange, setPickedRange] = useState<ProbeRange>('24h')
  const range = effectiveProbeRange(pickedRange, options)
  const [metric, setMetric] = useState<'cpu' | 'mem' | 'disk' | 'connections'>('cpu')
  const [loading, setLoading] = useState(true)
  const [series, setSeries] = useState<SystemSeries>({})
  const [bucketSec, setBucketSec] = useState(300)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    void fetch(`/api/series?server=${serverIndex}&range=${range}&metric=system`, {
      cache: 'no-store',
      signal: controller.signal,
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        return (await res.json()) as { success?: boolean; bucket_sec?: number; series?: SystemSeries }
      })
      .then((payload) => {
        if (controller.signal.aborted) return
        setSeries(payload.series || {})
        setBucketSec(payload.bucket_sec && payload.bucket_sec > 0 ? payload.bucket_sec : probeRangeBucketSec(range))
      })
      .catch(() => {
        if (!controller.signal.aborted) setSeries({})
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [serverIndex, range])

  const chart = useMemo(() => {
    const rows =
      metric === 'connections'
        ? connectionTrendRows(series, bucketSec)
        : systemTrendRows(
            metric === 'cpu'
              ? { cpu_pct: series.cpu_pct }
              : metric === 'mem'
                ? { mem_used: series.mem_used, mem_total: series.mem_total }
                : { disk_used: series.disk_used, disk_total: series.disk_total },
          )
    if (!rows.length) return null
    const W = 560
    const H = 136
    const padL = 38
    const padR = 12
    const padT = 12
    const padB = 22
    const plotW = W - padL - padR
    const plotH = H - padT - padB

    const keys = metric === 'connections' ? (['tcp', 'udp'] as const) : ([metric] as const)
    const vals = rows.flatMap((r) => keys.map((k) => r[k]).filter((v): v is number => typeof v === 'number' && Number.isFinite(v)))
    if (!vals.length) return null
    const maxY = metric === 'connections' ? Math.max(10, Math.ceil(Math.max(...vals) * 1.15)) : 100
    const minTs = rows[0].ts
    const maxTs = Math.max(minTs + 1, rows[rows.length - 1].ts)

    const buildLine = (key: string) => {
      const pts = rows.map((r) => {
        const v = r[key]
        const x = padL + ((r.ts - minTs) / (maxTs - minTs)) * plotW
        const valid = typeof v === 'number' && Number.isFinite(v)
        const y = valid ? padT + (1 - Math.min(maxY, Math.max(0, v)) / maxY) * plotH : padT + plotH
        return { x, y, valid }
      })
      return buildSegmentedBezier(pts).line
    }

    const lines =
      metric === 'connections'
        ? [
            { key: 'tcp', label: 'TCP', color: SERIES[0], d: buildLine('tcp') },
            { key: 'udp', label: 'UDP', color: SERIES[1], d: buildLine('udp') },
          ]
        : [
            {
              key: metric,
              label: metric === 'cpu' ? 'CPU %' : metric === 'mem' ? 'RAM %' : 'Disk %',
              // One series at a time: the first slot
              color: SERIES[0],
              d: buildLine(metric),
            },
          ]

    const latest = vals[vals.length - 1]
    const peak = Math.max(...vals)
    const avg = vals.reduce((a, b) => a + b, 0) / vals.length
    const multiDay = range.endsWith('d')
    return {
      W,
      H,
      padL,
      padR,
      padT,
      padB,
      plotW,
      plotH,
      maxY,
      lines,
      latest,
      peak,
      avg,
      startLabel: formatTs(minTs, multiDay),
      midLabel: formatTs(Math.round((minTs + maxTs) / 2), multiDay),
      endLabel: formatTs(maxTs, multiDay),
    }
  }, [series, metric, bucketSec, range])

  const unit = metric === 'connections' ? '' : '%'

  return (
    <div className="bsd-sys-chart">
      <div className="bsd-sys-controls">
        <div className="bfo-seg-pills">
          <button type="button" className={metric === 'cpu' ? 'is-active' : ''} onClick={() => setMetric('cpu')}>{t('cpu')}</button>
          <button type="button" className={metric === 'mem' ? 'is-active' : ''} onClick={() => setMetric('mem')}>{t('mem')}</button>
          <button type="button" className={metric === 'disk' ? 'is-active' : ''} onClick={() => setMetric('disk')}>{t('disk')}</button>
          <button type="button" className={metric === 'connections' ? 'is-active' : ''} onClick={() => setMetric('connections')}>{t('conns')}</button>
        </div>
        <div className="bfo-seg-pills">
          {options.map((opt) => (
            <button
              key={opt.key}
              type="button"
              className={range === opt.key ? 'is-active' : ''}
              onClick={() => setPickedRange(opt.key)}
            >
              {opt.key}
            </button>
          ))}
        </div>
      </div>

      {loading && !chart ? (
        <div className="bsd-empty-inline">Loading…</div>
      ) : !chart ? (
        <div className="bsd-empty-inline">{t('noSysHistory')}</div>
      ) : (
        <>
          <div className="bsd-sys-stats bb-mono">
            <span>{lang === 'en' ? 'Avg' : '均值'} <strong>{chart.avg.toFixed(1)}{unit}</strong></span>
            <span>{lang === 'en' ? 'Peak' : '峰值'} <strong>{chart.peak.toFixed(1)}{unit}</strong></span>
            <span>{lang === 'en' ? 'Latest' : '最新'} <strong>{chart.latest.toFixed(1)}{unit}</strong></span>
            {chart.lines.map((l) => (
              <span key={l.key} className="bsd-sys-leg"><i style={{ background: l.color }} />{l.label}</span>
            ))}
          </div>
          <svg className="bsd-sys-svg" viewBox={`0 0 ${chart.W} ${chart.H}`} preserveAspectRatio="none">
            {[0, 0.5, 1].map((frac) => {
              const y = chart.padT + frac * chart.plotH
              const label = Math.round(chart.maxY * (1 - frac))
              return (
                <g key={frac}>
                  <line x1={chart.padL} x2={chart.W - chart.padR} y1={y} y2={y} stroke="rgba(148,163,184,0.16)" strokeDasharray="3 3" />
                  <text x={chart.padL - 5} y={y + 3} textAnchor="end" fontSize="9" fill="#94a3b8" className="bb-mono">
                    {label}{unit}
                  </text>
                </g>
              )
            })}
            {chart.lines.map((l) =>
              l.d ? <path key={l.key} d={l.d} fill="none" stroke={l.color} strokeWidth="2" strokeLinecap="round" /> : null,
            )}
            <text x={chart.padL} y={chart.H - 4} fontSize="9" fill="#94a3b8" className="bb-mono">{chart.startLabel}</text>
            <text x={chart.padL + chart.plotW / 2} y={chart.H - 4} textAnchor="middle" fontSize="9" fill="#94a3b8" className="bb-mono">{chart.midLabel}</text>
            <text x={chart.W - chart.padR} y={chart.H - 4} textAnchor="end" fontSize="9" fill="#94a3b8" className="bb-mono">{chart.endLabel}</text>
          </svg>
        </>
      )}
    </div>
  )
}

export default function BackboneServerDetail({
  servers,
  forward,
  index,
  onSelectIndex,
  onClose,
}: BackboneServerDetailProps) {
  const server = servers[index]
  const formatSpeed = useNetworkSpeed()
  const [lang, setLang] = useState(readBackboneLang)
  const [colorMode, setColorMode] = useState(readBackboneColorMode)
  useEffect(() => {
    const sync = () => {
      setLang(readBackboneLang())
      setColorMode(readBackboneColorMode())
    }
    window.addEventListener('backbone-ui-change', sync)
    return () => window.removeEventListener('backbone-ui-change', sync)
  }, [])
  const t = makeTranslator(lang)

  // Find all real forward chains involving this server (LinkScope cross-reference!)
  const relatedChains = useMemo(() => {
    const name = server?.name?.trim()
    if (!name || !forward?.length) return []
    const out: Array<{ name: string; role: string; ms?: number }> = []
    for (const chain of forward) {
      for (const g of chain.groups || []) {
        if ((g.servers || []).some((s) => s.name === name)) {
          const role = g.role === 'entry' ? (lang === 'en' ? 'Entry Relay' : '入口中转') : g.role === 'mid' ? (lang === 'en' ? 'Mid Relay' : '中继节点') : (lang === 'en' ? 'Exit Landing' : '目标落地')
          out.push({ name: chain.name, role, ms: chain.end_to_end_ms })
          break
        }
      }
    }
    return out
  }, [server?.name, forward, lang])

  // Keyboard shortcuts: Esc closes; Left/[ and Right/] flip servers (Glassmorphism v3.4!)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        onClose()
      } else if (e.key === 'ArrowLeft' || e.key === '[') {
        e.preventDefault()
        onSelectIndex((index - 1 + servers.length) % servers.length)
      } else if (e.key === 'ArrowRight' || e.key === ']') {
        e.preventDefault()
        onSelectIndex((index + 1) % servers.length)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [index, servers.length, onSelectIndex, onClose])

  if (!server) return null

  const geo = resolveServerGeo(server)
  const category = classifyServer(server)
  const health = serverHealth(server)
  const carrierProf = resolveCarrierProfile(
    `${server.name || ''} ${server.provider_name || ''}`,
    category,
    server.return_routes,
  )
  // 只按站长在「节点线路」里写的内容（provider_name）推出三网线路，节点名不算
  const lineProf = server.provider_name ? resolveCarrierProfile(server.provider_name, category, server.return_routes) : null

  const memPct = server.mem_total && server.mem_used !== undefined ? (server.mem_used / server.mem_total) * 100 : 0
  const diskPct = server.disk_total && server.disk_used !== undefined ? (server.disk_used / server.disk_total) * 100 : 0
  const trafficUsed = server.traffic_used ?? server.traffic_used_total ?? 0
  const trafficPct = server.traffic_limit && server.traffic_limit > 0 ? (trafficUsed / server.traffic_limit) * 100 : 0
  const remaining = computeRemainingValue(server)
  const monthlyTraffic = computeMonthlyTrafficCost(server)
  const expiryTs = expiryTimestamp(server)
  const expiryDays = expiryTs !== undefined ? Math.ceil((expiryTs - Date.now()) / 86400000) : null
  // 后台填的币种原样显示（monitor 没有汇率，不换算成人民币）
  const monthly = monthlyPrice(server)

  return (
    <div className={`bsd-backdrop ${colorMode === 'light' ? 'bb-light' : ''}`} role="dialog" aria-modal="true" aria-label={server.name || '服务器详情'} onClick={onClose}>
      <div className="bsd-sheet" onClick={(e) => e.stopPropagation()}>
        {/* Top Hero Header */}
        <header className="bsd-header">
          <div className="bsd-head-left">
            {/* monitor 主题：光缆截面（与卡片、节点栏一致） */}
            <FiberGlyph series={server.ping} online={!!server.online} size={64} className="bsd-fiber" />
            <span className="bsd-flag">{flagOf(server.region_country || geo.country)}</span>
            <ProviderLogo path={server.provider_logo} name={server.provider_name} url={server.provider_url} size={28} />
            <div className="bsd-head-titles">
              <div className="bsd-title-row">
                <h2>{server.name || `节点 #${index + 1}`}</h2>
                <StatusPill server={server} en={lang === 'en'} />
                {/* monitor 主题：显示站长设的分组，而不是按名称猜的「中转 / 家宽 / 落地」 */}
                {server.group && <span className="bsd-role-chip">{server.group}</span>}
                {void [health, HeartPulse, countryFlag]}
              </div>
              <div className="bsd-sub-row bb-mono">
                <span><Globe size={11} /> {geo.cityZh}{geo.city && geo.city !== geo.cityZh ? ` (${geo.city})` : ''}</span>
                {server.virt && <span>· {server.virt === 'none' ? (lang === 'en' ? 'Bare metal' : '物理机') : server.virt}{server.arch ? ` · ${server.arch}` : ''}</span>}
                {server.provider_name && (
                  server.provider_url ? (
                    <a href={server.provider_url} target="_blank" rel="noopener noreferrer" className="bsd-provider-link">
                      · {server.provider_name} <ExternalLink size={10} />
                    </a>
                  ) : (
                    <span>· {server.provider_name}</span>
                  )
                )}
                <span>· <Clock size={11} /> {lang === 'en' ? 'Uptime' : '在线'} {fmtUptime(server.uptime)}</span>
              </div>
            </div>
          </div>

          <div className="bsd-head-right">
            {/* Prev / Next Server Switcher */}
            <div className="bsd-nav-group">
              <button
                type="button"
                title="上一台节点 (← 或 [)"
                onClick={() => onSelectIndex((index - 1 + servers.length) % servers.length)}
              >
                <ChevronLeft size={14} />
              </button>
              <span className="bb-mono">{index + 1} / {servers.length}</span>
              <button
                type="button"
                title="下一台节点 (→ 或 ])"
                onClick={() => onSelectIndex((index + 1) % servers.length)}
              >
                <ChevronRight size={14} />
              </button>
            </div>
            <button type="button" className="bsd-close-btn" onClick={onClose} aria-label="关闭详情">
              <X size={16} />
            </button>
          </div>
        </header>

        {/* 三网回程路由：monitor 不测回程，只在站长于主题设置「节点线路」里填了这台的线路时，
            按填写内容显示并注明来源；不再从节点名猜测 */}
        {lineProf && lineProf.carriers.length > 0 && (
          <div className="bsd-carrier-banner">
            <span className="bsd-cb-label">{lang === 'en' ? 'Return routes · set by operator' : '三网回程路由 · 站长标注'}</span>
            <div className="bsd-cb-chips bb-mono">
              {lineProf.carriers.map((c) => (
                <span
                  key={c.code}
                  className={`bsd-cb-chip ${c.premium ? 'is-premium' : ''}`}
                  style={{ '--chip-color': c.color } as React.CSSProperties}
                >
                  <i />
                  <em>{c.code === 'CT' ? '中国电信' : c.code === 'CU' ? '中国联通' : '中国移动'}</em>
                  <strong>{/^(unknown|回程未知)$/i.test(c.routeType.trim()) ? '未知' : c.routeType}</strong>
                </span>
              ))}
            </div>
            <div className="bsd-cb-speed bb-mono">
              <span><ArrowUp size={12} /> {formatSpeed(server.upload_speed ?? 0)}</span>
              <span><ArrowDown size={12} /> {formatSpeed(server.download_speed ?? 0)}</span>
            </div>
          </div>
        )}

        {/* Scrollable Content Body */}
        <div className="bsd-body">
          {/* Row 1: 用量与网速（与卡片同一套用量条）+ 三网延迟（最近 1 小时） */}
          <section className="mt-detail-hero" aria-label={lang === 'en' ? 'Usage and latency' : '用量与延迟'}>
            <div className="mt-detail-block">
              <div className="mt-block-title">{lang === 'en' ? 'Usage' : '用量'}</div>
              <NodeMeters server={server} lang={lang} />
              <NodeNet server={server} />
            </div>
            <div className="mt-detail-block">
              <div className="mt-block-title">
                {lang === 'en' ? 'Latency · last hour' : '延迟 · 最近 1 小时'}
                <span>{lang === 'en' ? 'per probe target' : '各探测目标'}</span>
              </div>
              {server.online && (server.ping?.length ?? 0) > 0 ? (
                <LatencyStrip series={server.ping} max={6} className="is-plain" />
              ) : (
                <div className="mt-empty">{server.online ? (lang === 'en' ? 'No latency probes on this node' : '这台没有延迟监控') : (lang === 'en' ? 'Offline' : '离线')}</div>
              )}
            </div>
          </section>
          {void [memPct, diskPct, trafficPct, trafficUsed, RadialGauge, Cpu, MemoryStick, HardDrive, Activity]}

          {/* Row 2: 2-Column Split — Multi-ISP Calibrated Latency Chart (Left) + Specs, Billing & Forward Chains (Right) */}
          <section className="bsd-split-grid">
            <div className="bsd-main-stack">
              <div className="bsd-panel">
                <div className="bsd-panel-head">
                  <div className="bsd-panel-title">
                    <Wifi size={14} />
                    <h3>{t('latencyHistoryTitle')}</h3>
                  </div>
                  <span className="bsd-panel-sub">{lang === 'en' ? 'Per probe target' : '各探测目标'}</span>
                </div>
                <MultiIspLatencyChart
                  serverIndex={index}
                  fallbackSeries={server.ping}
                  isLandingOrRes={false}
                />
              </div>

              <div className="bsd-panel">
                <div className="bsd-panel-head">
                  <div className="bsd-panel-title">
                    <Activity size={14} />
                    <h3>{t('sysHistoryTitle')}</h3>
                  </div>
                  <span className="bsd-panel-sub">{lang === 'en' ? 'CPU · memory · disk · connections' : 'CPU · 内存 · 硬盘 · 连接数'}</span>
                </div>
                <SystemLoadHistoryChart serverIndex={index} lang={lang} />
              </div>

              <NodeDailyTraffic index={index} server={server} title={t('dailyTrafficCardTitle')} lang={lang} />
            </div>

            <div className="bsd-side-stack">
              <div className="bsd-panel">
                <div className="bsd-panel-head">
                  <div className="bsd-panel-title">
                    <Server size={14} />
                    <h3>{t('specsTitle')}</h3>
                  </div>
                </div>
                <dl className="bsd-spec-list bb-mono">
                  <div>
                    <dt>{lang === 'en' ? 'CPU' : '处理器'}</dt>
                    <dd title={server.cpu_model}>{server.cpu_model || '—'}</dd>
                  </div>
                  <div>
                    <dt>{lang === 'en' ? 'OS' : '操作系统'}</dt>
                    <dd>{server.os || '—'}</dd>
                  </div>
                  <div>
                    <dt>{lang === 'en' ? 'Kernel / Arch' : '内核 / 架构'}</dt>
                    <dd>{server.kernel ? `${server.kernel} · ${server.arch || 'x86_64'}` : (server.arch || '—')}</dd>
                  </div>
                  {/* monitor agent 上报的虚拟化类型、Swap 与进程数 */}
                  {server.virt && (
                    <div>
                      <dt>{lang === 'en' ? 'Virtualization' : '虚拟化'}</dt>
                      <dd>{server.virt === 'none' ? (lang === 'en' ? 'Bare metal' : '物理机') : server.virt.toUpperCase()}</dd>
                    </div>
                  )}
                  {server.swap_total !== undefined && (
                    <div>
                      <dt>Swap</dt>
                      <dd>{server.swap_total > 0 ? `${formatBytes(server.swap_used ?? 0)} / ${formatBytes(server.swap_total)}` : (lang === 'en' ? 'None' : '未启用')}</dd>
                    </div>
                  )}
                  <div>
                    <dt>{lang === 'en' ? 'Connections' : '活跃连接'}</dt>
                    <dd>TCP {server.tcp_connections ?? 0} · UDP {server.udp_connections ?? 0}{server.procs !== undefined ? ` · ${server.procs} ${lang === 'en' ? 'procs' : '进程'}` : ''}</dd>
                  </div>
                  <div>
                    <dt>{lang === 'en' ? 'Throughput' : '实时吞吐'}</dt>
                    <dd>↑ {formatSpeed(server.upload_speed ?? 0)} / ↓ {formatSpeed(server.download_speed ?? 0)}</dd>
                  </div>
                </dl>
              </div>

              {(server.renewal_price !== undefined || server.expires_at || isPermanent(server)) && (
                <div className="bsd-panel">
                  <div className="bsd-panel-head">
                    <div className="bsd-panel-title">
                      <Wallet size={14} />
                      <h3>{t('billingCardTitle')}</h3>
                    </div>
                    {server.provider_url && (
                      <a href={server.provider_url} target="_blank" rel="noopener noreferrer" className="bfo-tl-renew">
                        {t('renewLink')} <ExternalLink size={10} />
                      </a>
                    )}
                  </div>
                  <dl className="bsd-spec-list bb-mono">
                    <div>
                      <dt>{lang === 'en' ? 'Expiry' : '到期时间'}</dt>
                      <dd className={expiryDays !== null && expiryDays <= 14 ? 'is-warn' : ''}>
                        {isPermanent(server)
                          ? t('permanent')
                          : server.expires_at
                            ? `${server.expires_at.slice(0, 10)}${expiryDays !== null ? ` (${expiryDays < 0 ? t('expired') : expiryDays === 0 ? t('todayDue') : `${expiryDays}d`})` : ''}`
                            : '—'}
                      </dd>
                    </div>
                    {server.renewal_price !== undefined && (
                      <div>
                        <dt>{lang === 'en' ? 'Renewal' : '续费价格'}</dt>
                        <dd>
                          {formatMoney(
                            server.renewal_price,
                            server.renewal_currency || 'CNY',
                            (server.renewal_currency || 'CNY').toUpperCase() === 'CNY',
                            true,
                          )}
                          {server.renewal_cycle ? ` / ${CYCLE_LABELS[server.renewal_cycle]}` : ''}
                        </dd>
                      </div>
                    )}
                    {monthly && (
                      <div>
                        <dt>{t('monthlyCost')}</dt>
                        <dd>{money(monthly.value, monthly.currency, 2)} / {lang === 'en' ? 'mo' : '月'}</dd>
                      </div>
                    )}
                    {remaining && (
                      <div>
                        <dt>{t('remainingValue')}</dt>
                        <dd className="is-ok">
                          {formatMoney(remaining.value, remaining.currency, remaining.isCny, true)} ({remaining.days}d)
                        </dd>
                      </div>
                    )}
                    {monthlyTraffic && (
                      <div>
                        <dt>{t('pricePerTb')}</dt>
                        <dd>{formatMoney(monthlyTraffic.perTB, monthlyTraffic.currency, monthlyTraffic.isCny, true)} / TB</dd>
                      </div>
                    )}
                  </dl>
                </div>
              )}

              {/* monitor 没有转发链：没有任何转发链数据时整块不显示，免得每台都写「独立节点」 */}
              {(forward?.length ?? 0) > 0 && (
              <div className="bsd-panel">
                <div className="bsd-panel-head">
                  <div className="bsd-panel-title">
                    <Network size={14} />
                    <h3>{t('chainsTitle')}</h3>
                  </div>
                  <span className="bsd-panel-sub bb-mono">{relatedChains.length}</span>
                </div>
                {relatedChains.length > 0 ? (
                  <div className="bsd-chain-list">
                    {relatedChains.map((ch, ci) => (
                      <div key={ci} className="bsd-chain-row">
                        <span className="bsd-chain-role">{ch.role}</span>
                        <strong title={ch.name}>{ch.name}</strong>
                        {ch.ms ? <span className="bsd-chain-ms bb-mono">{ch.ms.toFixed(1)} ms</span> : null}
                      </div>
                    ))}
                  </div>
                ) : (
                  <div className="bsd-empty-inline">{lang === 'en' ? 'Standalone node' : '独立节点，暂未挂载到主控转发链'}</div>
                )}
              </div>
              )}
            </div>
          </section>

          {/* Row 3: Full AI & Streaming Unlock Matrix — monitor 不做解锁检测，没有数据时不显示 */}
          {(server.unlocks?.length ?? 0) > 0 && (
          <section className="bsd-panel">
            <div className="bsd-panel-head">
              <div className="bsd-panel-title">
                <ShieldCheck size={14} />
                <h3>{t('unlocksTitle')}</h3>
              </div>
              <span className="bsd-panel-sub">{lang === 'en' ? 'Live controller unlock probe' : '实时读取主控解锁探测结果'}</span>
            </div>
            <UnlockMatrix unlocks={server.unlocks} />
          </section>
          )}
        </div>
      </div>
    </div>
  )
}
