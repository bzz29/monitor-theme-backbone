import type { ProbeServer } from './types'

export const CYCLE_LABELS = {
  month: '月', quarter: '季', half_year: '半年', year: '年',
  two_year: '两年', three_year: '三年', five_year: '五年', permanent: '永久',
} as const

// A buyout has no recurring monthly cost; its purchase price is still displayed.
export const CYCLE_MONTHS = { month: 1, quarter: 3, half_year: 6, year: 12, two_year: 24, three_year: 36, five_year: 60, permanent: Infinity } as const
export const CYCLE_DAYS = { month: 30, quarter: 90, half_year: 180, year: 365, two_year: 730, three_year: 1095, five_year: 1825, permanent: Infinity } as const
/**
 * 汇总用的人民币续费价：优先主控换算的 renewal_price_cny；没有换算时（例如主控重启后汇率还没取到）
 * 只有原币种本来就是人民币才用原价，外币返回 undefined，免得把美元、欧元直接当人民币相加。
 */
export function renewalPriceCny(server: Pick<ProbeServer, 'renewal_price' | 'renewal_price_cny' | 'renewal_currency'>): number | undefined {
  const valid = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0
  if (valid(server.renewal_price_cny)) return server.renewal_price_cny
  return valid(server.renewal_price) && (server.renewal_currency?.trim().toUpperCase() || 'CNY') === 'CNY' ? server.renewal_price : undefined
}

export const isPermanent = (server: Pick<ProbeServer, 'renewal_cycle'>): boolean => server.renewal_cycle === 'permanent'

type Priced = Pick<ProbeServer, 'renewal_price' | 'renewal_price_cny' | 'renewal_currency' | 'renewal_cycle'>
const validPrice = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0

/** 续费价：有人民币换算时用换算值，否则按后台填的币种原样返回（monitor 没有汇率，不做换算）。 */
export function renewalPrice(server: Priced): { value: number; currency: string } | null {
  if (validPrice(server.renewal_price_cny)) return { value: server.renewal_price_cny, currency: 'CNY' }
  if (validPrice(server.renewal_price)) return { value: server.renewal_price, currency: server.renewal_currency?.trim().toUpperCase() || 'CNY' }
  return null
}

/** 按付款周期摊到每月的价格，币种同上；一次性买断没有月成本。 */
export function monthlyPrice(server: Priced): { value: number; currency: string } | null {
  if (isPermanent(server)) return null
  const price = renewalPrice(server)
  const months = CYCLE_MONTHS[server.renewal_cycle ?? 'month']
  if (!price || !months || !Number.isFinite(months)) return null
  return { value: price.value / months, currency: price.currency }
}

/**
 * Permanent servers never expire, including when an old expiry date remains.
 *
 * monitor counts the days left on the provider's calendar (`expires_in_days`).
 * Callers turn this timestamp into days with Math.ceil((ts - now) / day), so it
 * is placed just inside that many days from now: the figure then matches the
 * hub's, 0 on the day itself, whatever the visitor's time zone.
 */
export function expiryTimestamp(server: Pick<ProbeServer, 'renewal_cycle' | 'expires_at' | 'expires_in_days'>, now = Date.now()): number | undefined {
  if (isPermanent(server) || !server.expires_at) return undefined
  if (typeof server.expires_in_days === 'number' && Number.isFinite(server.expires_in_days)) {
    return now + server.expires_in_days * 86400000 - 1000
  }
  const time = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(server.expires_at) ? `${server.expires_at}T23:59:59` : server.expires_at)
  return Number.isFinite(time) ? time : undefined
}

/** 最近到期的几台（含已过期，天数为负），按剩余天数从少到多；天数和卡片一样向上取整 */
export function upcomingExpiries(servers: Array<Pick<ProbeServer, 'name' | 'renewal_cycle' | 'expires_at' | 'expires_in_days'>>, now = Date.now(), limit = 3): Array<{ name: string; days: number }> {
  return servers
    .flatMap((server) => {
      const at = expiryTimestamp(server, now)
      return at === undefined ? [] : [{ name: server.name || '', at }]
    })
    .sort((a, b) => a.at - b.at)
    .slice(0, limit)
    .map(({ name, at }) => ({ name, days: Math.ceil((at - now) / 86400000) }))
}
