export const BACKBONE_ZOOM_MIN = 0.75
export const BACKBONE_ZOOM_MAX = 3.4
/** 6400× puts the camera ~2.3 km up (a ~1.7 × 3 km view: a few blocks); the original stopped at 24× (~610 km). */
export const BACKBONE_3D_ZOOM_MAX = 6400
export const BACKBONE_2D_ZOOM_MAX = 4.8

const GLOBE_RADIUS = 100
const GLOBE_ALTITUDE_AT_1X = 230

const RADAR_RADIUS_AT_MIN = 380
const RADAR_RADIUS_AT_MAX = 125

export function clampBackboneZoom(zoom: number, maxZoom = BACKBONE_ZOOM_MAX): number {
  if (!Number.isFinite(zoom)) return 1.18
  return Math.max(BACKBONE_ZOOM_MIN, Math.min(maxZoom, zoom))
}

/**
 * Strictly monotonic physical-altitude mapping from 3D globe zoom [0.75, 24] to camera distance [406.7, 109.6].
 * Surface altitude h = d - R = 230 / zoom, so visual ground magnification scales linearly with zoom with ZERO dead zone.
 */
export function globeDistanceForZoom(zoom: number): number {
  const z = clampBackboneZoom(zoom, BACKBONE_3D_ZOOM_MAX)
  return GLOBE_RADIUS + GLOBE_ALTITUDE_AT_1X / z
}

/**
 * Height above the globe's radius for lines and markers that float over the map. Around 24× the
 * original heights (0.2–0.4 units, ≈ 13–25 km) are nothing next to the camera's altitude; closer
 * in they would sit a good part of the way up to the camera and drift off their cities, so they
 * are kept to 4 % of the camera's altitude (the imagery lies on the radius itself).
 */
export function overlayHeight(h: number, zoom: number): number {
  const altitude = GLOBE_ALTITUDE_AT_1X / Math.max(BACKBONE_ZOOM_MIN, Number.isFinite(zoom) ? zoom : 1)
  return Math.min(h, Math.max(0.0006, altitude * 0.04))
}

/**
 * Strictly monotonic invertible mapping between zoom [0.75, 3.4] and Orbit Radar camera radius [380, 125].
 */
export function radarRadiusForZoom(zoom: number): number {
  const z = clampBackboneZoom(zoom, BACKBONE_ZOOM_MAX)
  const t = Math.log(z / BACKBONE_ZOOM_MIN) / Math.log(BACKBONE_ZOOM_MAX / BACKBONE_ZOOM_MIN)
  return RADAR_RADIUS_AT_MIN * Math.pow(RADAR_RADIUS_AT_MAX / RADAR_RADIUS_AT_MIN, t)
}

export function radarZoomForRadius(radius: number): number {
  const r = Math.max(RADAR_RADIUS_AT_MAX, Math.min(RADAR_RADIUS_AT_MIN, Number.isFinite(radius) ? radius : 268))
  const t = Math.log(r / RADAR_RADIUS_AT_MIN) / Math.log(RADAR_RADIUS_AT_MAX / RADAR_RADIUS_AT_MIN)
  return clampBackboneZoom(BACKBONE_ZOOM_MIN * Math.pow(BACKBONE_ZOOM_MAX / BACKBONE_ZOOM_MIN, t), BACKBONE_ZOOM_MAX)
}

/**
 * Compute multiplicative zoom factor from a WheelEvent across Chrome, Firefox, Safari, mouse wheel, and trackpad.
 * Scrolling UP (deltaY < 0) or pinching OUT (ctrlKey + deltaY < 0) returns factor > 1 (zoom in).
 */
export function wheelZoomFactor(e: { deltaY: number; deltaMode: number; ctrlKey?: boolean }): number {
  let dy = e.deltaY
  if (e.deltaMode === 1) dy *= 16
  else if (e.deltaMode === 2) dy *= 120
  const clamped = Math.max(-140, Math.min(140, dy))
  const sens = e.ctrlKey ? 0.0085 : 0.0022
  return Math.exp(-clamped * sens)
}
