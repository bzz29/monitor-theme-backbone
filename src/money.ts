// Money in the currency each node is billed in. monitor stores a three-letter
// ISO 4217 code per node and keeps no exchange rates, so amounts in different
// currencies are totalled side by side rather than converted into one.

const FORMATS = new Map<string, Intl.NumberFormat>()

/**
 * Formatted as monitor's own theme does (Intl, zh-CN): ¥30.00, US$18.00, HK$80.00.
 * Hubs before 1.3.1 stored the code unchecked, and Intl throws on a bad one.
 */
export function money(amount: number, currency: string, digits = 2): string {
  const code = currency.trim().toUpperCase() || 'CNY'
  const key = `${code}:${digits}`
  try {
    let format = FORMATS.get(key)
    if (!format) {
      format = new Intl.NumberFormat('zh-CN', {
        style: 'currency',
        currency: code,
        minimumFractionDigits: digits,
        maximumFractionDigits: digits,
      })
      FORMATS.set(key, format)
    }
    return format.format(amount)
  } catch {
    return `${code} ${amount.toFixed(digits)}`.trim()
  }
}

/** Running totals keyed by currency code. */
export type MoneyTotals = Map<string, number>

export function addMoney(totals: MoneyTotals, currency: string, amount: number): void {
  if (!Number.isFinite(amount)) return
  const code = currency.trim().toUpperCase() || 'CNY'
  totals.set(code, (totals.get(code) ?? 0) + amount)
}

export function scaleMoney(totals: MoneyTotals, factor: number): MoneyTotals {
  return new Map([...totals].map(([code, amount]) => [code, amount * factor]))
}

/** "US$18 · ¥30", largest first; null when nothing is above zero. */
export function formatTotals(totals: MoneyTotals, digits = 0): string | null {
  const parts = [...totals]
    .filter(([, amount]) => amount > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([code, amount]) => money(amount, code, digits))
  return parts.length ? parts.join(' · ') : null
}
