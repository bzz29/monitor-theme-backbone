// A stand-in monitor hub for developing the theme without a real one:
//   node scripts/mock-hub.mjs        (listens on 127.0.0.1:9911)
//   npm run dev                      (Vite proxies /api and /cdn-cgi here)
// Serves the anonymous read API the theme uses, with made-up nodes, ping
// history that rises in the UTC+8 evening peak, and a fake /cdn-cgi/trace.
import { createServer } from 'node:http'
import { createHash } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname, join, normalize, resolve } from 'node:path'

const PORT = Number(process.env.PORT || 9911)
const DIST = resolve('dist')
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.txt': 'text/plain', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.bin': 'application/octet-stream' }
const NODES = [
  ['HK-1 香港 CN2', 'HK'], ['东京 IIJ', 'JP'], ['SG 新加坡', 'SG'], ['LA 洛杉矶 9929', 'US'],
  ['法兰克福 DE', 'DE'], ['首尔 KR', 'KR'], ['伦敦 UK', 'GB'], ['上海 移动', 'CN'],
  // --many: 32 nodes, to check the layouts that grow with the fleet
  ...(process.argv.includes('--many')
    ? Array.from({ length: 24 }, (_, i) => {
        const c = ['HK', 'JP', 'SG', 'US', 'DE', 'KR', 'CN'][i % 7]
        return [`扩容节点 ${String(i + 9).padStart(2, '0')} ${c}`, c]
      })
    : []),
].map(([name, country], i) => ({ id: i + 1, name, country }))
const PROBES = { 1: '上海电信', 2: '北京联通', 3: '广州移动', 4: 'Cloudflare' }
const BASE_MS = { HK: 30, JP: 55, SG: 70, US: 150, DE: 210, KR: 60, GB: 220, CN: 12 }
const start = Date.now()
let historyCalls = 0
let historyRefused = 0

const rand = (seed) => { const x = Math.sin(seed) * 10000; return x - Math.floor(x) }
const peak = (ts) => { const h = (new Date(ts * 1000).getUTCHours() + 8) % 24; return h >= 20 && h < 24 ? 1 : 0 }

function node(n) {
  const t = (Date.now() - start) / 1000
  const online = n.id !== 7
  const cpu = 8 + 30 * rand(n.id * 7 + Math.floor(t / 2))
  return {
    id: n.id, name: n.name, sort: n.id, public: true, online, country: n.country,
    group: ['US', 'DE', 'GB'].includes(n.country) ? '欧美' : '亚太',
    last_seen: Math.floor(Date.now() / 1000) - (online ? 1 : 7200), last_seen_ago: online ? 1 : 7200,
    metrics: online ? {
      uptime: 86400 * n.id + Math.floor(t), cpu, load: [cpu / 50, cpu / 60, cpu / 70],
      mem_total: 2 * 2 ** 30, mem_used: (0.3 + 0.4 * rand(n.id)) * 2 * 2 ** 30, swap_total: 0, swap_used: 0,
      disk_total: 40 * 2 ** 30, disk_used: 12 * 2 ** 30, net_rx: 2e5 + 4e6 * rand(t + n.id), net_tx: 1e5 + 2e6 * rand(t * 3 + n.id),
      total_rx: 9e11, total_tx: 5e11, month_rx: 1.2e11, month_tx: 0.8e11, tcp: 40 + n.id * 3, udp: 5, procs: 120,
    } : null,
    os: 'Debian GNU/Linux 12', kernel: '6.1.0-28-amd64', arch: 'x86_64', virt: n.id === 2 ? 'none' : n.id === 5 ? 'lxc' : 'kvm', cpu_name: 'AMD EPYC 7763', cpu_cores: 2,
    mem_total: 2 * 2 ** 30, swap_total: 0, disk_total: 40 * 2 ** 30, agent_version: '1.0.0',
    // Mixed currencies, as an operator billed by providers in several countries has.
    price: n.id === 8 ? 30 : n.id === 3 ? 80 : 5 + n.id, currency: n.id === 8 ? 'CNY' : n.id === 3 ? 'HKD' : 'USD', billing_cycle: n.id % 2 ? 'monthly' : 'yearly', expires_at: '2027-03-01', expires_in: 90,
    // LA's provider counts in thousands: its 1 TB quota should read "1.00 TB".
    traffic_limit: 1e12, traffic_base: n.id === 4 ? 1000 : 1024, traffic_mode: 'both', traffic_reset_day: 1,
    total_rx: 9e11, total_tx: 5e11, month_rx: 1.2e11, month_tx: 0.8e11, month_used: 2e11, month_start: '2026-12-01',
    day_rx: 4e9, day_tx: 2e9,
  }
}

function history(id, url) {
  const hours = Math.min(Number(url.searchParams.get('hours') || 6), 30 * 24)
  const points = Math.min(1440, Math.max(60, Number(url.searchParams.get('points') || 360)))
  const step = Math.max(60, Math.floor((hours * 3600) / points))
  const now = Math.floor(Date.now() / 1000)
  const from = now - hours * 3600
  const n = NODES.find((x) => x.id === id)
  const series = url.searchParams.get('series')
  const out = { metrics: [], ping: [], probes: PROBES, loss: {}, step }
  for (let ts = from - (from % step); ts <= now; ts += step) {
    if (series !== 'ping') {
      out.metrics.push({ ts, cpu: 10 + 40 * rand(ts + id), mem_used: 1e9, disk_used: 12 * 2 ** 30, net_rx: 1e6 * rand(ts), net_tx: 5e5 * rand(ts + 1), tcp: 50, udp: 6, procs: 120 })
    }
  }
  if (series !== 'metrics') {
    for (const task of Object.keys(PROBES).map(Number)) {
      const base = (BASE_MS[n.country] || 80) + task * 6 + (task === 4 ? -20 : 0)
      for (let ts = from - (from % step); ts <= now; ts += step) {
        const jitter = 8 * rand(ts * task + id)
        const lost = peak(ts) && rand(ts + task) < 0.08
        out.ping.push(lost
          ? { task_id: task, ts, latency: null, loss: 100 }
          : { task_id: task, ts, latency: Math.max(1, Math.round(base * Math.max(0.2, 1 + 0.6 * peak(ts)) + jitter)), band: [base - 2, base + jitter + 10], ...(peak(ts) ? { loss: 2 } : {}) })
      }
      out.loss[task] = 1.5
    }
  }
  return out
}

const send = (res, status, body, type = 'application/json; charset=utf-8') => {
  res.writeHead(status, { 'Content-Type': type, 'Cache-Control': 'no-store' })
  res.end(typeof body === 'string' ? body : JSON.stringify(body))
}

const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost')
  const p = url.pathname
  if (p === '/api/me') return send(res, 200, { authed: false, github: false, site_name: 'Mock 探针', public_page: true, history_days: 30 })
  if (p === '/api/nodes') return send(res, 200, { nodes: NODES.map(node) })
  if (p === '/api/themes/backbone/config') {
    return send(res, 200, { node_locations: '伦敦 UK = -0.12,51.5,London', node_lines: 'HK-1 香港 CN2 = 电信 CN2 GIA', ping_isp: '', visitor_trace: true, color_mode: process.argv.includes('--light') ? 'light' : 'dark' })
  }
  const m = /^\/api\/nodes\/(\d+)\/metrics$/.exec(p)
  if (m) {
    historyCalls++
    // --flaky: refuse some as the hub's HISTORY_GATE does when four are already running.
    if (process.argv.includes('--flaky') && Math.random() < 0.3) {
      historyRefused++
      return send(res, 503, '查询历史的请求太多，稍后再试', 'text/plain; charset=utf-8')
    }
    return send(res, 200, history(Number(m[1]), url))
  }
  if (p === '/__stats') return send(res, 200, { historyCalls, historyRefused })
  if (['/favicon.svg', '/favicon.ico', '/apple-touch-icon.png'].includes(p)) return send(res, 404, '', 'text/plain')
  if (p === '/cdn-cgi/trace') {
    // --visitor=<ip>[,<country>] pretends the visitor comes from that address, e.g. --visitor=221.183.1.1,CN
    const [ip, loc] = (process.argv.find((a) => a.startsWith('--visitor='))?.slice(10) || '203.0.113.42,HK').split(',')
    return send(res, 200, `fl=1\nh=mock\nip=${ip}\nts=0\nvisit_scheme=https\ncolo=HKG\nhttp=http/2\nloc=${loc || 'CN'}\ntls=TLSv1.3\n`, 'text/plain')
  }
  if (p.startsWith('/api/')) return send(res, 404, '没有这个接口', 'text/plain; charset=utf-8')
  // Like the hub: serve the built theme from dist/, unknown paths fall back to index.html.
  const file = join(DIST, normalize(decodeURIComponent(p)).replace(/^([/\\])+/, ''))
  const target = file.startsWith(DIST) && existsSync(file) && statSync(file).isFile() ? file : join(DIST, 'index.html')
  if (!existsSync(target)) return send(res, 404, '先运行 npm run build', 'text/plain; charset=utf-8')
  res.writeHead(200, { 'Content-Type': TYPES[extname(target)] || 'application/octet-stream' })
  res.end(readFileSync(target))
})

// Minimal RFC 6455 server side: handshake, then one unmasked frame per push.
// Like the hub, `?gzip` gets each push gzipped as a binary frame, otherwise text.
function frame(text, gzip) {
  const payload = gzip ? gzipSync(Buffer.from(text)) : Buffer.from(text)
  const op = gzip ? 0x82 : 0x81
  const len = payload.length
  const head = len < 126 ? Buffer.from([op, len])
    : len < 65536 ? Buffer.from([op, 126, len >> 8, len & 255])
    : Buffer.concat([Buffer.from([op, 127, 0, 0, 0, 0]), Buffer.from([(len >>> 24) & 255, (len >>> 16) & 255, (len >>> 8) & 255, len & 255])])
  return Buffer.concat([head, payload])
}

server.on('upgrade', (req, socket) => {
  if (!req.url.startsWith('/api/ws')) return socket.destroy()
  const accept = createHash('sha1').update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64')
  socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`)
  const gzip = new URL(req.url, 'http://localhost').searchParams.has('gzip')
  const push = () => socket.write(frame(JSON.stringify({ admin: false, nodes: NODES.map(node) }), gzip))
  push()
  const timer = setInterval(push, 2000)
  socket.on('data', (buf) => { if ((buf[0] & 0x0f) === 0x8) socket.end() })
  socket.on('close', () => clearInterval(timer))
  socket.on('error', () => clearInterval(timer))
})

server.listen(PORT, '127.0.0.1', () => console.log(`mock monitor hub on http://127.0.0.1:${PORT}`))
