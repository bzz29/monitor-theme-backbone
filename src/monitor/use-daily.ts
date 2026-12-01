// Daily traffic for a chart, rebuilt from monitor's history (`/api/daily`,
// answered in the browser by ./client). null until it arrives or when it
// fails, so the chart can show what the live payload has meanwhile.
import { useEffect, useState } from 'react'

export type DailyRow = { date: string; uplink: number; downlink: number; total: number }

/** `server` is a node's index in the payload, or 'all' for the fleet sum. */
export function useDailyTraffic(server: number | 'all', days = 30): DailyRow[] | null {
  const [rows, setRows] = useState<DailyRow[] | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    setRows(null)
    fetch(`/api/daily?server=${server}&days=${days}`, { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: { success?: boolean; rows?: DailyRow[] } | null) => {
        if (!controller.signal.aborted && body?.success && Array.isArray(body.rows) && body.rows.length > 0) setRows(body.rows)
      })
      .catch(() => {})
    return () => controller.abort()
  }, [server, days])
  return rows
}
