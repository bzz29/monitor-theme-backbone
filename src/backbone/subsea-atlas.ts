import { geoDistance, geoInterpolate } from 'd3-geo'

export interface AmbientCable {
  id: string
  name: string
  region: 'transpac' | 'asia' | 'eu-asia' | 'transatl' | 'americas' | 'europe' | 'africa' | 'oceania'
  waypoints: [number, number][]
  strands: number
}

export interface GlobalHubDot {
  code: string
  name: string
  coords: [number, number]
}

/** Major global submarine cable landing hubs & IXPs (subtle ambient coastal shimmer). */
export const GLOBAL_HUB_DOTS: readonly GlobalHubDot[] = [
  // East & Southeast Asia
  { code: 'HKG', name: 'Hong Kong', coords: [114.17, 22.32] },
  { code: 'TPE', name: 'Taipei', coords: [121.56, 25.03] },
  { code: 'TYO', name: 'Tokyo / Chikura', coords: [139.95, 34.98] },
  { code: 'OSA', name: 'Osaka', coords: [135.5, 34.69] },
  { code: 'SHA', name: 'Shanghai', coords: [121.85, 31.05] },
  { code: 'ICN', name: 'Busan / Seoul', coords: [129.07, 35.18] },
  { code: 'SIN', name: 'Singapore', coords: [103.82, 1.35] },
  { code: 'BKK', name: 'Bangkok', coords: [100.5, 13.76] },
  { code: 'SGN', name: 'Ho Chi Minh', coords: [106.66, 10.82] },
  { code: 'CGK', name: 'Jakarta', coords: [106.85, -6.21] },
  { code: 'MNL', name: 'Manila / Luzon', coords: [120.98, 14.6] },
  { code: 'GUM', name: 'Guam', coords: [144.79, 13.44] },
  { code: 'HNL', name: 'Hawaii', coords: [-157.86, 21.31] },
  // Oceania
  { code: 'SYD', name: 'Sydney', coords: [151.21, -33.87] },
  { code: 'MEL', name: 'Melbourne', coords: [144.96, -37.81] },
  { code: 'PER', name: 'Perth', coords: [115.86, -31.95] },
  { code: 'AKL', name: 'Auckland', coords: [174.76, -36.85] },
  // North America
  { code: 'SEA', name: 'Seattle / Oregon', coords: [-123.9, 45.6] },
  { code: 'YVR', name: 'Vancouver', coords: [-123.12, 49.28] },
  { code: 'SJC', name: 'San Jose / Bay', coords: [-122.42, 37.77] },
  { code: 'LAX', name: 'Los Angeles', coords: [-118.4, 33.94] },
  { code: 'DAL', name: 'Dallas', coords: [-96.8, 32.78] },
  { code: 'ORD', name: 'Chicago', coords: [-87.63, 41.88] },
  { code: 'YYZ', name: 'Toronto', coords: [-79.38, 43.65] },
  { code: 'NYC', name: 'New York', coords: [-74.01, 40.71] },
  { code: 'IAD', name: 'Ashburn / Virginia', coords: [-77.49, 39.04] },
  { code: 'MIA', name: 'Miami', coords: [-80.19, 25.76] },
  // South America
  { code: 'FOR', name: 'Fortaleza', coords: [-38.54, -3.72] },
  { code: 'GRU', name: 'Sao Paulo', coords: [-46.33, -23.96] },
  { code: 'EZE', name: 'Buenos Aires', coords: [-58.38, -34.6] },
  { code: 'SCL', name: 'Santiago', coords: [-70.67, -33.45] },
  { code: 'BOG', name: 'Bogota', coords: [-74.07, 4.71] },
  // Europe
  { code: 'DUB', name: 'Dublin', coords: [-6.26, 53.35] },
  { code: 'LON', name: 'London / Bude', coords: [-0.13, 51.51] },
  { code: 'AMS', name: 'Amsterdam', coords: [4.9, 52.37] },
  { code: 'PAR', name: 'Paris', coords: [2.35, 48.86] },
  { code: 'FRA', name: 'Frankfurt', coords: [8.68, 50.11] },
  { code: 'ZRH', name: 'Zurich', coords: [8.54, 47.37] },
  { code: 'MIL', name: 'Milan', coords: [9.19, 45.46] },
  { code: 'MRS', name: 'Marseille', coords: [5.37, 43.3] },
  { code: 'MAD', name: 'Madrid', coords: [-3.7, 40.42] },
  { code: 'LIS', name: 'Lisbon', coords: [-9.14, 38.72] },
  { code: 'STO', name: 'Stockholm', coords: [18.07, 59.33] },
  { code: 'HEL', name: 'Helsinki', coords: [24.94, 60.17] },
  { code: 'WAW', name: 'Warsaw', coords: [21.01, 52.23] },
  { code: 'IST', name: 'Istanbul', coords: [28.98, 41.01] },
  // Middle East, South Asia & Africa
  { code: 'CAI', name: 'Suez / Cairo', coords: [32.55, 29.97] },
  { code: 'DXB', name: 'Fujairah / Dubai', coords: [56.33, 25.13] },
  { code: 'BOM', name: 'Mumbai', coords: [72.88, 19.08] },
  { code: 'MAA', name: 'Chennai', coords: [80.27, 13.08] },
  { code: 'LOS', name: 'Lagos', coords: [3.38, 6.52] },
  { code: 'NBO', name: 'Mombasa / Nairobi', coords: [39.67, -4.04] },
  { code: 'JNB', name: 'Johannesburg', coords: [28.05, -26.2] },
  { code: 'CPT', name: 'Cape Town', coords: [18.42, -33.92] },
]

/** Real-world global subsea & terrestrial backbone corridors for rich ambient atlas texture. */
export const GLOBAL_SUBSEA_ATLAS: readonly AmbientCable[] = [
  // Trans-Pacific North & Central
  { id: 'amb:faster', name: 'FASTER', region: 'transpac', strands: 3, waypoints: [[139.95, 34.98], [156, 40.5], [178, 45.2], [-158, 46.8], [-138, 46.2], [-124.0, 45.5]] },
  { id: 'amb:ncp', name: 'New Cross Pacific', region: 'transpac', strands: 3, waypoints: [[121.85, 31.05], [130, 31.5], [142, 35.2], [162, 41.2], [-174, 44.5], [-148, 44.8], [-124.0, 45.5]] },
  { id: 'amb:jupiter', name: 'JUPITER', region: 'transpac', strands: 3, waypoints: [[139.95, 34.98], [155, 36.2], [176, 38.0], [-162, 37.8], [-139, 36.2], [-118.4, 33.94]] },
  { id: 'amb:unity', name: 'Unity / EAC-Pacific', region: 'transpac', strands: 2, waypoints: [[139.95, 34.98], [158, 33.0], [-176, 33.2], [-152, 33.5], [-132, 34.0], [-118.4, 33.94]] },
  { id: 'amb:plcn', name: 'PLCN / HK-Americas', region: 'transpac', strands: 3, waypoints: [[114.27, 22.29], [120.8, 21.2], [128.5, 22.8], [145, 25.5], [168, 28.0], [-168, 29.8], [-142, 31.5], [-118.42, 33.88]] },
  { id: 'amb:guam-lax', name: 'HK-Guam-Hawaii-LA', region: 'transpac', strands: 2, waypoints: [[121.84, 24.86], [124.2, 23.4], [132, 18.5], [144.79, 13.44], [168, 17.5], [-157.86, 21.31], [-138, 27.5], [-118.42, 33.88]] },
  { id: 'amb:syd-hnl', name: 'Southern Cross / Hawaiki', region: 'oceania', strands: 2, waypoints: [[151.21, -33.87], [174.76, -36.85], [-176, -16], [-166, 4], [-157.86, 21.31], [-136, 31], [-122.42, 37.77]] },
  { id: 'amb:tyo-gum-syd', name: 'JGA-North / South', region: 'oceania', strands: 2, waypoints: [[139.96, 34.96], [143.5, 24.5], [144.79, 13.44], [150, -4], [154, -20], [151.21, -33.87]] },

  // Intra-Asia dense optical corridors
  { id: 'amb:apg', name: 'APG', region: 'asia', strands: 3, waypoints: [[103.82, 1.35], [107.8, 6.5], [111.5, 13.5], [114.27, 22.29], [118.4, 22.7], [121.41, 25.17], [131.5, 30.2], [139.96, 34.96]] },
  { id: 'amb:sjc2', name: 'SJC2', region: 'asia', strands: 3, waypoints: [[103.64, 1.32], [108.5, 5.2], [113.5, 12.8], [115.6, 20.8], [121.2, 21.1], [122.6, 24.5], [121.84, 24.86], [126.5, 29.8], [134.8, 32.8], [139.96, 34.96]] },
  { id: 'amb:eac', name: 'EAC-C2C', region: 'asia', strands: 2, waypoints: [[103.82, 1.35], [111, 7.5], [119.5, 14.5], [122.5, 22.2], [125.5, 28.5], [135.5, 33.0], [139.95, 34.98]] },
  { id: 'amb:sin-per', name: 'INDIGO-West', region: 'oceania', strands: 2, waypoints: [[103.82, 1.35], [105.5, -8.5], [110, -21], [115.86, -31.95], [134, -36.5], [151.21, -33.87]] },

  // Europe-Asia / Indian Ocean / Red Sea / Africa
  { id: 'amb:smw5', name: 'SeaMeWe-5', region: 'eu-asia', strands: 3, waypoints: [[5.37, 43.3], [16, 36], [32.55, 29.97], [43.2, 12.6], [56.33, 25.13], [72.88, 19.08], [80.27, 13.08], [94, 6.5], [103.82, 1.35]] },
  { id: 'amb:aae1', name: 'AAE-1', region: 'eu-asia', strands: 2, waypoints: [[5.37, 43.3], [20, 34.5], [32.55, 29.97], [44.5, 12.2], [62, 16.5], [76, 8.2], [93, 5.2], [103.82, 1.35], [114.17, 22.32]] },
  { id: 'amb:2africa-w', name: '2Africa West / Equiano', region: 'africa', strands: 2, waypoints: [[-4.54, 50.83], [-9.14, 38.72], [-18, 15], [3.38, 6.52], [10, -18], [18.42, -33.92]] },
  { id: 'amb:2africa-e', name: '2Africa East / PEACE', region: 'africa', strands: 2, waypoints: [[18.42, -33.92], [38, -22], [39.67, -4.04], [48, 11], [56.33, 25.13], [72.88, 19.08]] },

  // Trans-Atlantic & South Atlantic
  { id: 'amb:havfrus', name: 'Havfrus / AEC-2', region: 'transatl', strands: 3, waypoints: [[-74.01, 40.71], [-52, 47.5], [-28, 53.2], [-6.26, 53.35], [4.9, 52.37]] },
  { id: 'amb:grace', name: 'Grace Hopper / Dunant', region: 'transatl', strands: 3, waypoints: [[-74.01, 40.71], [-50, 44.2], [-26, 48.0], [-4.54, 50.83], [2.35, 48.86], [8.68, 50.11]] },
  { id: 'amb:marea', name: 'MAREA', region: 'transatl', strands: 2, waypoints: [[-75.9, 36.85], [-52, 38.5], [-28, 41.2], [-9.14, 38.72], [-3.7, 40.42], [5.37, 43.3]] },
  { id: 'amb:ellalink', name: 'EllaLink', region: 'transatl', strands: 2, waypoints: [[-9.14, 38.72], [-19, 24], [-28, 10], [-38.54, -3.72], [-46.33, -23.96]] },

  // Pan-European Terrestrial & Subsea Rings
  { id: 'amb:eu-core', name: 'Pan-European Core', region: 'europe', strands: 2, waypoints: [[-0.13, 51.51], [4.9, 52.37], [8.68, 50.11], [8.54, 47.37], [9.19, 45.46], [5.37, 43.3], [2.35, 48.86], [-0.13, 51.51]] },
  { id: 'amb:eu-nordic', name: 'Nordic & Central Fiber', region: 'europe', strands: 2, waypoints: [[4.9, 52.37], [12.57, 55.68], [18.07, 59.33], [24.94, 60.17], [21.01, 52.23], [8.68, 50.11]] },
  { id: 'amb:eu-east', name: 'Danube–Bosphorus Core', region: 'europe', strands: 2, waypoints: [[8.68, 50.11], [16.37, 48.21], [26.1, 44.43], [28.98, 41.01], [32.55, 29.97]] },

  // Americas Subsea & Terrestrial Cores
  { id: 'amb:latam', name: 'SAm-1 / Monet', region: 'americas', strands: 2, waypoints: [[-80.19, 25.76], [-64, 15], [-38.54, -3.72], [-34, -14], [-46.33, -23.96], [-58.38, -34.6]] },
  { id: 'amb:curie', name: 'Curie / South America-1 West', region: 'americas', strands: 2, waypoints: [[-118.4, 33.94], [-104, 16], [-84, 5], [-81, -12], [-70.67, -33.45]] },
  { id: 'amb:us-west', name: 'US West I-5 Core', region: 'americas', strands: 2, waypoints: [[-123.12, 49.28], [-122.33, 47.61], [-122.6, 42.5], [-122.42, 37.77], [-118.4, 33.94]] },
  { id: 'amb:us-south', name: 'US Southern Optical Core', region: 'americas', strands: 2, waypoints: [[-118.4, 33.94], [-109, 33.0], [-96.8, 32.78], [-84.4, 33.75], [-77.49, 39.04], [-74.01, 40.71]] },
  { id: 'amb:us-north', name: 'US Northern Long-Haul', region: 'americas', strands: 2, waypoints: [[-122.33, 47.61], [-105, 43.5], [-87.63, 41.88], [-79.38, 43.65], [-74.01, 40.71]] },
]

type MacroRegion = 'east-asia' | 'south-asia' | 'oceania' | 'europe' | 'mea' | 'africa' | 'north-america' | 'south-america'

export function classifyMacroRegion(p: [number, number]): MacroRegion {
  const [lon, lat] = p
  if (lon <= -30) return lat >= 12 ? 'north-america' : 'south-america'
  if (lon >= 110 && lat <= -10) return 'oceania'
  if (lon >= 92 && lon <= 165 && lat > -10 && lat <= 55) return 'east-asia'
  if (lon >= 62 && lon < 92 && lat >= 0 && lat <= 42) return 'south-asia'
  if (lon >= -25 && lon <= 45 && lat >= 34) return 'europe'
  if (lon > 28 && lon < 62 && lat >= 12 && lat <= 42) return 'mea'
  if (lon >= -25 && lon <= 55 && lat < 34) return 'africa'
  return lon >= 45 ? 'east-asia' : 'europe'
}

/**
 * Compute realistic ocean-aware waypoints between any two stations worldwide so probe fibers
 * follow genuine subsea corridors (Trans-Pacific, Trans-Atlantic, Indian Ocean/Suez, EllaLink, Southern Cross, etc.).
 */
export interface CableLandingStation {
  id: string
  name: string
  nameZh: string
  coords: [number, number]
  cables: string
}

/** Authentic real-world submarine Cable Landing Stations (CLS) at exact coastal beach coordinates. */
export const REAL_CABLE_LANDING_STATIONS: readonly CableLandingStation[] = [
  { id: 'cls:tko', name: 'Tseung Kwan O CLS', nameZh: '香港将军澳 CLS', coords: [114.27, 22.29], cables: 'PLCN · APG · SJC2 · AAE-1' },
  { id: 'cls:tamsui', name: 'Tamsui / Bali CLS', nameZh: '台北淡水 CLS', coords: [121.41, 25.17], cables: 'TPE · APG · SJC2' },
  { id: 'cls:toucheng', name: 'Toucheng CLS', nameZh: '宜兰头城 CLS', coords: [121.84, 24.86], cables: 'PLCN · APG · EAC-C2C' },
  { id: 'cls:chikura', name: 'Chikura CLS', nameZh: '千叶千仓 CLS', coords: [139.96, 34.96], cables: 'FASTER · JUPITER · Unity · SJC' },
  { id: 'cls:shima', name: 'Shima CLS', nameZh: '三重志摩 CLS', coords: [136.86, 34.33], cables: 'FASTER · JUPITER · APG' },
  { id: 'cls:chongming', name: 'Chongming CLS', nameZh: '上海崇明 CLS', coords: [121.85, 31.52], cables: 'NCP · TPE · APG' },
  { id: 'cls:tuas', name: 'Tuas CLS', nameZh: '新加坡大士 CLS', coords: [103.64, 1.32], cables: 'SEA-ME-WE 5 · AAE-1 · SJC2' },
  { id: 'cls:hermosa', name: 'Hermosa / El Segundo CLS', nameZh: '洛杉矶海滩 CLS', coords: [-118.42, 33.88], cables: 'PLCN · JUPITER · Unity' },
  { id: 'cls:bandon', name: 'Tierra del Mar / Bandon CLS', nameZh: '俄勒冈登陆站 CLS', coords: [-123.97, 45.20], cables: 'FASTER · NCP · JUPITER' },
  { id: 'cls:marseille', name: 'Marseille CLS', nameZh: '马赛登陆站 CLS', coords: [5.35, 43.29], cables: 'SEA-ME-WE 5 · AAE-1 · PEACE' },
  { id: 'cls:bude', name: 'Bude CLS', nameZh: '英国布德 CLS', coords: [-4.55, 50.83], cables: 'Grace Hopper · AEC-2' },
]

/** Infer authentic real-world submarine or terrestrial backbone system name between two coordinates. */
export function inferSubseaCableLabel(a: [number, number], b: [number, number]): string {
  const km = geoDistance(a, b) * 6371
  if (km < 160) return '跨境陆缆 / 城域光纤'
  const ra = classifyMacroRegion(a)
  const rb = classifyMacroRegion(b)
  const pairHas = (r1: MacroRegion, r2: MacroRegion) => (ra === r1 && rb === r2) || (ra === r2 && rb === r1)
  if (pairHas('east-asia', 'north-america')) {
    const na = ra === 'north-america' ? a : b
    const as = ra === 'east-asia' ? a : b
    if (na[1] > 41) return 'FASTER / NCP 海缆'
    if (as[0] > 130) return 'JUPITER / Unity 海缆'
    return 'PLCN / JUPITER 海缆'
  }
  if (pairHas('east-asia', 'europe')) return 'SEA-ME-WE 5 / AAE-1 海缆'
  if (pairHas('europe', 'north-america')) return 'Grace Hopper / MAREA 海缆'
  if (ra === 'east-asia' && rb === 'east-asia') {
    if (km < 950) return 'APG / EAC-C2C 海缆'
    return 'APG / SJC2 东亚海缆'
  }
  if (ra === 'north-america' && rb === 'north-america') {
    if (Math.abs(a[0] - b[0]) < 8) return 'US I-5 西海岸陆缆'
    return 'US I-10 / I-80 跨洲陆缆'
  }
  if (ra === 'europe' && rb === 'europe') return '泛欧陆缆骨干'
  return '国际海底光缆'
}

export function buildRealisticCorridorWaypoints(a: [number, number], b: [number, number]): [number, number][] {
  const km = geoDistance(a, b) * 6371
  if (km < 160) return [a, b]

  const ra = classifyMacroRegion(a)
  const rb = classifyMacroRegion(b)
  const pairHas = (r1: MacroRegion, r2: MacroRegion) => (ra === r1 && rb === r2) || (ra === r2 && rb === r1)
  const orient = (firstRegion: MacroRegion, pts: [number, number][]): [number, number][] =>
    ra === firstRegion ? pts : pts.reverse()

  // 1. East Asia <-> North America (Authentic Trans-Pacific seabed routing: Bashi Channel -> Chikura/Japan Trench -> North/Central Pacific -> Hermosa/Oregon CLS)
  if (pairHas('east-asia', 'north-america')) {
    const start = ra === 'east-asia' ? a : b
    const end = ra === 'east-asia' ? b : a
    const isNorthUS = end[1] > 41
    const isEastUS = end[0] > -104
    const landingUS: [number, number] = isNorthUS ? [-124.0, 45.2] : [-118.42, 33.88]

    // Every East Asia origin converges at ONE shared junction off Chikura / Boso (Japan's real trans-Pacific
    // landing cluster), so routes that physically share the same subsea system merge into a single trunk.
    const TRANSPAC_JUNCTION: [number, number] = [141.2, 34.2]
    const eastPts: [number, number][] = [start]
    if (start[0] < 118 && start[1] < 24.5) {
      // Shenzhen / Hong Kong -> Tseung Kwan O offshore -> Bashi Channel (strictly south of Taiwan) -> East of Okinawa
      eastPts.push([114.5, 22.1], [120.75, 21.15], [128.5, 24.2], TRANSPAC_JUNCTION)
    } else if (start[0] < 126 && start[1] >= 24.0 && start[1] <= 26.5) {
      // Taipei -> Toucheng CLS -> Philippine Sea -> South of Japan
      eastPts.push([122.1, 24.9], [131.0, 27.5], TRANSPAC_JUNCTION)
    } else if (start[0] < 132) {
      // Shanghai / East China -> East China Sea -> South of Kyushu -> Chikura offshore
      eastPts.push([125.5, 30.8], [134.5, 31.8], TRANSPAC_JUNCTION)
    } else {
      // Tokyo / Osaka -> Chikura CLS offshore
      eastPts.push(TRANSPAC_JUNCTION)
    }

    const oceanPts: [number, number][] = isNorthUS
      ? [
          [156.5, 39.8],
          [178.0, 43.8],
          [-160.0, 45.5],
          [-138.0, 45.6],
          landingUS,
        ]
      : [
          [157.5, 35.6],
          [179.0, 36.6],
          [-158.0, 36.2],
          [-136.0, 35.2],
          landingUS,
        ]

    const tailPts: [number, number][] = isEastUS
      ? [[-112.0, 33.4], [-104.0, 32.3], end]
      : [end]

    return orient('east-asia', [...eastPts, ...oceanPts, ...tailPts])
  }

  // 2. Europe <-> North America (Trans-Atlantic ocean arc via North Atlantic)
  if (pairHas('europe', 'north-america')) {
    const eu = ra === 'europe' ? a : b
    const na = ra === 'europe' ? b : a
    const midLat = Math.max(38, Math.min(54, (eu[1] + na[1]) * 0.5 + 3.2))
    const wp1: [number, number] = [-54, Math.max(36, na[1] + 3.0)]
    const wp2: [number, number] = [-30, midLat]
    const wp3: [number, number] = [-10, Math.min(54, eu[1] - 0.5)]
    return orient('north-america', [na, wp1, wp2, wp3, eu])
  }

  // 3. Europe <-> South America (South Atlantic via Lisbon / Fortaleza — EllaLink)
  if (pairHas('europe', 'south-america')) {
    const eu = ra === 'europe' ? a : b
    const sa = ra === 'europe' ? b : a
    return orient('europe', [eu, [-10, 37], [-22, 18], [-34, -2], sa])
  }

  // 4. North America <-> South America (Caribbean / Atlantic or Pacific offshore curve)
  if (pairHas('north-america', 'south-america')) {
    const na = ra === 'north-america' ? a : b
    const sa = ra === 'north-america' ? b : a
    const usePacific = na[0] < -102 && sa[0] < -65
    if (usePacific) {
      return orient('north-america', [na, [-104, 16], [-85, 4], [-80, -14], sa])
    }
    return orient('north-america', [na, [-74, 18], [-54, 6], [-40, -10], sa])
  }

  // 5. East Asia <-> Europe (Authentic SEA-ME-WE 5 / AAE-1 maritime route: SCS -> Singapore -> Malacca -> Sri Lanka -> Red Sea -> Suez -> Med -> Marseille)
  if (pairHas('east-asia', 'europe')) {
    const start = ra === 'east-asia' ? a : b
    const end = ra === 'east-asia' ? b : a
    const pts: [number, number][] = [
      start,
      [113.5, 13.5],
      [103.64, 1.32],
      [98.5, 5.2],
      [80.5, 5.5],
      [60.5, 13.5],
      [43.3, 12.6],
      [38.2, 20.5],
      [32.55, 29.97],
      [18.5, 35.2],
      [9.5, 40.5],
      [5.35, 43.29],
      end,
    ]
    return orient('east-asia', pts)
  }

  // 6. Europe <-> Middle East or South Asia (Mediterranean -> Suez -> Red Sea)
  if (pairHas('europe', 'mea') || pairHas('europe', 'south-asia')) {
    const eu = ra === 'europe' ? a : b
    const dst = ra === 'europe' ? b : a
    const pts: [number, number][] = ra === 'south-asia' || rb === 'south-asia'
      ? [eu, [16, 36], [32.5, 30], [44, 13], [60, 17], dst]
      : [eu, [18, 36], [32.5, 30], [44, 18], dst]
    return orient('europe', pts)
  }

  // 7. Oceania <-> Americas (Southern Cross / Hawaiki via Central Pacific)
  if (pairHas('oceania', 'north-america') || pairHas('oceania', 'south-america')) {
    const oc = ra === 'oceania' ? a : b
    const am = ra === 'oceania' ? b : a
    if (ra === 'south-america' || rb === 'south-america') {
      return orient('oceania', [oc, [-165, -38], [-120, -39], am])
    }
    return orient('oceania', [oc, [175, -18], [-164, 8], [-156, 22], [-136, 31], am])
  }

  // 8. Oceania <-> East/Southeast Asia (JGA / INDIGO offshore curve)
  if (pairHas('oceania', 'east-asia')) {
    const oc = ra === 'oceania' ? a : b
    const as = ra === 'oceania' ? b : a
    const viaWest = as[0] < 116
    const pts: [number, number][] = viaWest
      ? [oc, [120, -24], [108, -10], as]
      : [oc, [152, -16], [146, 8], as]
    return orient('oceania', pts)
  }

  // 9. Europe <-> Africa (2Africa West/East coastal arc)
  if (pairHas('europe', 'africa')) {
    const eu = ra === 'europe' ? a : b
    const af = ra === 'europe' ? b : a
    const viaEast = af[0] > 22
    const pts: [number, number][] = viaEast
      ? [eu, [18, 35], [33, 28], [44, 10], [42, -12], af]
      : [eu, [-10, 36], [-18, 15], [0, -2], af]
    return orient('europe', pts)
  }

  // 10. Intra-Asia authentic subsea maritime curves (Taiwan Strait / Bashi Channel / Okinawa Trough)
  if (ra === 'east-asia' && rb === 'east-asia' && km >= 260) {
    const lowLat = Math.min(a[1], b[1])
    const highLat = Math.max(a[1], b[1])
    const lowLon = Math.min(a[0], b[0])
    const highLon = Math.max(a[0], b[0])
    // Pearl River Delta <-> Taiwan (Taiwan Strait South -> Tamsui/Bali offshore)
    if (lowLon >= 112 && highLon <= 123 && lowLat >= 21 && highLat <= 26.5) {
      const west = a[0] < b[0] ? a : b
      const east = a[0] < b[0] ? b : a
      const pts: [number, number][] = [west, [114.6, 22.0], [118.4, 22.5], [120.3, 24.3], east]
      return a[0] < b[0] ? pts : pts.reverse()
    }
    // Pearl River Delta / Taiwan <-> Japan: reuse the SAME feeders + Chikura junction as the trans-Pacific
    // systems (APG / SJC2 / PLCN all land in the Boso cluster), so these links bundle instead of running loose.
    if (highLon >= 134 && lowLon <= 124 && lowLat >= 20) {
      const west = a[0] < b[0] ? a : b
      const east = a[0] < b[0] ? b : a
      const junction: [number, number] = [141.2, 34.2]
      const viaJunction = east[0] > 138
      const pts: [number, number][] =
        west[0] < 118
          ? [west, [114.5, 22.1], [120.75, 21.15], [128.5, 24.2], ...(viaJunction ? [junction] : []), east]
          : [west, [122.1, 24.9], [131.0, 27.5], ...(viaJunction ? [junction] : []), east]
      return a[0] < b[0] ? pts : pts.reverse()
    }
    const midLon = (a[0] + b[0]) * 0.5 + (a[1] < 10 || b[1] < 10 ? 3.2 : 1.9)
    const midLat = (a[1] + b[1]) * 0.5 - (a[1] < 10 || b[1] < 10 ? 1.5 : 0.8)
    return [a, [midLon, midLat], b]
  }

  // 11. Intra-Europe gentle arc
  if (ra === 'europe' && rb === 'europe' && km >= 220) {
    const midLon = (a[0] + b[0]) * 0.5
    const midLat = (a[1] + b[1]) * 0.5 + (Math.abs(a[0] - b[0]) > 8 ? 1.1 : 0.5)
    return [a, [midLon, midLat], b]
  }

  // 12. North America domestic terrestrial gentle curve
  if (ra === 'north-america' && rb === 'north-america') {
    const midLon = (a[0] + b[0]) * 0.5
    const midLat = (a[1] + b[1]) * 0.5 + (Math.abs(a[0] - b[0]) > 10 ? -1.4 : 0.7)
    return [a, [midLon, midLat], b]
  }

  return [a, b]
}

/**
 * Unwrap longitudes into a continuous monotonic track (handling the 180° antimeridian cleanly),
 * run Catmull-Rom spline interpolation for silky kink-free ocean curves, then re-wrap to [-180, 180].
 */
export function sampleSmoothCable(
  waypoints: readonly [number, number][],
  stepsPerSegment = 14,
): [number, number][] {
  if (waypoints.length < 2) return [...waypoints]
  if (waypoints.length === 2) {
    const interp = geoInterpolate(waypoints[0], waypoints[1])
    const total = Math.max(12, stepsPerSegment * 2)
    const out: [number, number][] = []
    for (let i = 0; i <= total; i++) {
      out.push(interp(i / total))
    }
    return out
  }

  // Unwrap longitudes so antimeridian crossings (e.g. 165 -> -168) interpolate smoothly as 165 -> 192
  const unwrapped: [number, number][] = [[waypoints[0][0], waypoints[0][1]]]
  for (let i = 1; i < waypoints.length; i++) {
    let lon = waypoints[i][0]
    const prevLon = unwrapped[i - 1][0]
    while (lon - prevLon > 180) lon -= 360
    while (lon - prevLon < -180) lon += 360
    unwrapped.push([lon, waypoints[i][1]])
  }

  const out: [number, number][] = []
  const n = unwrapped.length
  for (let i = 0; i < n - 1; i++) {
    const p0 = unwrapped[Math.max(0, i - 1)]
    const p1 = unwrapped[i]
    const p2 = unwrapped[i + 1]
    const p3 = unwrapped[Math.min(n - 1, i + 2)]

    const startStep = i === 0 ? 0 : 1
    for (let s = startStep; s <= stepsPerSegment; s++) {
      const t = s / stepsPerSegment
      const t2 = t * t
      const t3 = t2 * t
      const lon = 0.5 * (
        (2 * p1[0]) +
        (-p0[0] + p2[0]) * t +
        (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 +
        (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3
      )
      const lat = 0.5 * (
        (2 * p1[1]) +
        (-p0[1] + p2[1]) * t +
        (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 +
        (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3
      )
      const wrappedLon = ((((lon + 180) % 360) + 360) % 360) - 180
      out.push([wrappedLon, Math.max(-85, Math.min(85, lat))])
    }
  }
  return out
}
