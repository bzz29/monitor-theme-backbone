// The overview's world map: land as a field of dots, each node city as a marker
// in its latency class colour with its city code, and a thin link from the China
// probe side to each city with a pulse of light running along it (the globe's
// fibre flow, in miniature). Cities with several nodes show a count.
import { useEffect, useMemo, useState } from 'react'
import { geoEquirectangular, geoPath } from 'd3-geo'
import { feature } from 'topojson-client'
import type { GeometryCollection, Topology } from 'topojson-specification'
import { UNKNOWN_CSS, latencyCss } from '../monitor/latency-palette'

export type MapNode = {
  code: string
  city: string
  coords: [number, number]
  online: boolean
  /** Mean latency to the probe targets; undefined when there is no reading */
  ms?: number
  name: string
  index: number
}

const W = 720
const H = 268
const LAT_TOP = 78
const LAT_BOTTOM = -56
const STEP = 2.4 // degrees between land dots
/** Where the China carrier probes sit, for the links (Shanghai, the usual 电信 probe city). */
const ORIGIN: [number, number] = [121.47, 31.23]

const x = (lon: number) => ((lon + 180) / 360) * W
const y = (lat: number) => ((LAT_TOP - lat) / (LAT_TOP - LAT_BOTTOM)) * H

// Built once per page: one SVG path that draws every land dot (zero-length round-capped segments).
let landDots: string | null = null
async function loadLandDots(): Promise<string> {
  if (landDots) return landDots
  const topo = (await import('world-atlas/land-110m.json')).default as unknown as Topology<{ land: GeometryCollection }>
  const land = feature(topo, topo.objects.land)
  const cols = Math.round(360 / STEP)
  const rows = Math.round((LAT_TOP - LAT_BOTTOM) / STEP)
  const canvas = document.createElement('canvas')
  canvas.width = cols
  canvas.height = rows
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) return (landDots = '')
  const projection = geoEquirectangular()
    .scale(cols / (2 * Math.PI))
    .translate([cols / 2, (LAT_TOP / (LAT_TOP - LAT_BOTTOM)) * rows])
  ctx.fillStyle = '#000'
  ctx.beginPath()
  geoPath(projection, ctx)(land)
  ctx.fill()
  const px = ctx.getImageData(0, 0, cols, rows).data
  let d = ''
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (px[(r * cols + c) * 4 + 3] > 96) {
        const lon = -180 + (c + 0.5) * STEP
        const lat = LAT_TOP - (r + 0.5) * STEP
        d += `M${x(lon).toFixed(1)} ${y(lat).toFixed(1)}h0`
      }
    }
  }
  return (landDots = d)
}

type Group = { code: string; city: string; at: [number, number]; nodes: MapNode[]; color: string; online: boolean; ms?: number }

function groupNodes(nodes: MapNode[]): Group[] {
  const by = new Map<string, MapNode[]>()
  for (const n of nodes) by.set(n.code, [...(by.get(n.code) ?? []), n])
  return [...by].map(([code, list]) => {
    const live = list.filter((n) => n.online)
    const ms = live.map((n) => n.ms).filter((v): v is number => typeof v === 'number' && v > 0)
    const mean = ms.length ? ms.reduce((a, b) => a + b, 0) / ms.length : undefined
    return {
      code,
      city: list[0].city,
      at: [x(list[0].coords[0]), y(list[0].coords[1])] as [number, number],
      nodes: list,
      online: live.length > 0,
      ms: mean,
      color: live.length ? latencyCss(mean) : UNKNOWN_CSS,
    }
  })
}

/** Labels to the right of their marker unless that collides; then left, above, below. */
function placeLabels(groups: Group[]): Array<{ g: Group; lx: number; ly: number; anchor: 'start' | 'end' | 'middle' }> {
  // Every marker is an obstacle too, so a label never covers another city's dot
  const placed: Array<{ x0: number; y0: number; x1: number; y1: number }> = groups.map((g) => ({
    x0: g.at[0] - 5,
    y0: g.at[1] - 5,
    x1: g.at[0] + 5,
    y1: g.at[1] + 5,
  }))
  const out: Array<{ g: Group; lx: number; ly: number; anchor: 'start' | 'end' | 'middle' }> = []
  const sorted = [...groups].sort((a, b) => b.nodes.length - a.nodes.length)
  for (const g of sorted) {
    const w = 24 + (g.nodes.length > 1 ? 14 : 0)
    const [gx, gy] = g.at
    const options: Array<[number, number, 'start' | 'end' | 'middle']> = [
      [gx + 8, gy + 3.5, 'start'],
      [gx - 8, gy + 3.5, 'end'],
      [gx, gy - 9, 'middle'],
      [gx, gy + 15, 'middle'],
      [gx + 8, gy - 6, 'start'],
      [gx + 8, gy + 13, 'start'],
    ]
    let chosen = options[0]
    for (const o of options) {
      const x0 = o[2] === 'start' ? o[0] : o[2] === 'end' ? o[0] - w : o[0] - w / 2
      const box = { x0, y0: o[1] - 9, x1: x0 + w, y1: o[1] + 2 }
      if (!placed.some((p) => box.x0 < p.x1 && box.x1 > p.x0 && box.y0 < p.y1 && box.y1 > p.y0)) {
        chosen = o
        placed.push(box)
        break
      }
    }
    out.push({ g, lx: chosen[0], ly: chosen[1], anchor: chosen[2] })
  }
  return out
}

export function NodeMap({ nodes, showOrigin, en = false, onOpen }: { nodes: MapNode[]; showOrigin: boolean; en?: boolean; onOpen?: (index: number) => void }) {
  const [dots, setDots] = useState(landDots ?? '')
  useEffect(() => {
    if (dots) return
    let alive = true
    loadLandDots().then((d) => alive && setDots(d)).catch(() => undefined)
    return () => {
      alive = false
    }
  }, [dots])

  const groups = useMemo(() => groupNodes(nodes), [nodes])
  const labels = useMemo(() => placeLabels(groups), [groups])
  const [ox, oy] = [x(ORIGIN[0]), y(ORIGIN[1])]

  return (
    <svg className="mt-map" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={en ? 'Nodes on a world map' : '节点在世界地图上的位置'}>
      <path className="mt-map-land" d={dots} />
      {showOrigin &&
        groups.map((g, i) => {
          const [gx, gy] = g.at
          if (Math.hypot(gx - ox, gy - oy) < 6) return null
          const cx = (gx + ox) / 2
          const cy = Math.min(gy, oy) - Math.min(60, Math.hypot(gx - ox, gy - oy) * 0.28)
          const d = `M${ox.toFixed(1)} ${oy.toFixed(1)}Q${cx.toFixed(1)} ${cy.toFixed(1)} ${gx.toFixed(1)} ${gy.toFixed(1)}`
          return (
            <g key={`l-${g.code}`} className={`mt-map-link ${g.online ? '' : 'is-off'}`} style={{ color: g.color }}>
              <path className="mt-map-link-base" d={d} />
              <path className="mt-map-link-pulse" d={d} pathLength={100} style={{ animationDelay: `${(i * 0.53) % 3}s` }} />
            </g>
          )
        })}
      {showOrigin && (
        <g className="mt-map-origin" transform={`translate(${ox.toFixed(1)} ${oy.toFixed(1)})`}>
          <circle r="4.5" />
        </g>
      )}
      {groups.map((g) => (
        <g
          key={`n-${g.code}`}
          className={`mt-map-node ${g.online ? '' : 'is-off'} ${onOpen ? 'is-link' : ''}`}
          transform={`translate(${g.at[0].toFixed(1)} ${g.at[1].toFixed(1)})`}
          style={{ color: g.color }}
          onClick={onOpen ? () => onOpen(g.nodes[0].index) : undefined}
        >
          <title>
            {`${g.code} · ${g.city}\n${g.nodes
              .map((n) => `${n.name}  ${n.online ? (typeof n.ms === 'number' && n.ms > 0 ? `${Math.round(n.ms)} ms` : en ? 'no data' : '暂无数据') : en ? 'offline' : '离线'}`)
              .join('\n')}`}
          </title>
          {g.online && <circle className="mt-map-ping" r="4" />}
          <circle className="mt-map-dot" r="4" />
        </g>
      ))}
      {labels.map(({ g, lx, ly, anchor }) => (
        <text key={`t-${g.code}`} className={`mt-map-label ${g.online ? '' : 'is-off'}`} x={lx.toFixed(1)} y={ly.toFixed(1)} textAnchor={anchor}>
          {g.code}
          {g.nodes.length > 1 && <tspan className="mt-map-count">{` ×${g.nodes.length}`}</tspan>}
        </text>
      ))}
    </svg>
  )
}
