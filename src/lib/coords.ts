/**
 * Coordinate parsing and formatting.
 *
 * Accepts decimal degrees, degrees/minutes/seconds and degrees/decimal-minutes
 * in one parser, because in the field people read coordinates off whatever
 * device they happen to be holding.
 */

export type Axis = 'lat' | 'lon'

function hemisphereFor(dd: number, axis: Axis): string {
  if (axis === 'lat') return dd >= 0 ? 'N' : 'S'
  return dd >= 0 ? 'E' : 'W'
}

/** Every dash, degree mark and prime people and devices write, as one of each. */
const plain = (raw: string) =>
  raw
    .replace(/[\s\u200b\ufeff]+/g, ' ')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u00ba\u02da]/g, '\u00b0')
    .replace(/[\u2033\u201c\u201d]|''|\u2032\u2032|\u2019\u2019/g, '"')
    .replace(/[\u2032\u2018\u2019]/g, "'")
    .toUpperCase()
    .replace(/\bNORTH\b/g, 'N')
    .replace(/\bSOUTH\b/g, 'S')
    .replace(/\bEAST\b/g, 'E')
    .replace(/\bWEST\b/g, 'W')
    .trim()

// Without its sign and letter. Only the last number may have decimals.
const NUM = String.raw`(\d{1,3})`
const LAST = String.raw`(\d{1,2}(?:\.\d*)?)`
const DEG_SEP = String.raw`(?:\s?°\s?|\s?:\s?|-|\s)`
const MIN_SEP = String.raw`(?:\s?'\s?|\s?:\s?|-|\s)`
const SHAPES = [
  /^(\d{1,3}(?:\.\d*)?|\.\d+)\s?°?$/,
  new RegExp(`^${NUM}${DEG_SEP}${LAST}\\s?'?$`),
  new RegExp(`^${NUM}${DEG_SEP}(\\d{1,2})${MIN_SEP}${LAST}\\s?"?$`),
]

/**
 * Parse a coordinate written in DD, DMS or DDM. Returns decimal degrees, or
 * NaN if the text is not a coordinate on this axis.
 *
 * The whole text has to read as one coordinate: nothing in it is skipped.
 * Deliberately strict about things that are ambiguous rather than merely
 * unusual: "-27 N" contradicts itself, "27 30 16 S N" has two letters, "27 75.0"
 * has impossible minutes, "27.5 30" mixes a fractional degree with a minutes
 * field, and "29,42" is 29.42 to one reader and 29 degrees 42 minutes to
 * another. All are rejected instead of being silently reinterpreted: a wrong
 * coordinate that looks plausible is the worst outcome for a rescue crew.
 */
export function parseCoord(raw: string | null | undefined, axis: Axis): number {
  if (raw == null) return NaN
  let s = plain(String(raw))

  const letters = s.match(/[A-Z]/g) ?? []
  const [plus, minus] = axis === 'lat' ? ['N', 'S'] : ['E', 'W']
  let negative = false
  if (letters.length > 0) {
    // One letter, of this axis, in front or behind.
    if (letters.length > 1 || (letters[0] !== plus && letters[0] !== minus)) return NaN
    negative = letters[0] === minus
    if (s.startsWith(letters[0])) s = s.slice(1).trim()
    else if (s.endsWith(letters[0])) s = s.slice(0, -1).trim()
    else return NaN
  }
  if (/^[-+]/.test(s)) {
    // A sign alongside an explicit hemisphere says it twice, or contradicts it.
    if (letters.length > 0) return NaN
    negative = s[0] === '-'
    s = s.slice(1).trim()
  }

  const m = SHAPES.map((shape) => shape.exec(s)).find((x) => x !== null)
  if (!m) return NaN
  const [deg, min = 0, sec = 0] = m.slice(1).map(Number)
  if (min >= 60 || sec >= 60) return NaN

  const size = deg + min / 60 + sec / 3600
  if (!Number.isFinite(size) || size > (axis === 'lat' ? 90 : 180)) return NaN
  // Never -0, which would print with the wrong letter.
  return negative && size !== 0 ? -size : size
}

/** Decimal degrees, e.g. `27.987850`. */
export function toDD(dd: number, digits = 6): string {
  return Number.isFinite(dd) ? dd.toFixed(digits) : ''
}

/**
 * The pieces of a coordinate, for a form that gives each its own box.
 *
 * These exist so a split-field editor and the printed string cannot disagree.
 * The rounding carry is the reason: rounding has to happen once, on the total
 * in the smallest unit, or a position lands on the impossible `59' 60.0"`.
 * That rule used to live inside each formatter; now it lives here and the
 * formatters are built on top, so there is one implementation of it.
 *
 * `min` and `sec` are unsigned and the sign is carried by `hemi`, which is how
 * a chart prints them and how a crew reads them aloud.
 */
export interface DdmParts {
  deg: number
  min: number
  hemi: string
}

export interface DmsParts {
  deg: number
  min: number
  sec: number
  hemi: string
}

/** Degrees and decimal minutes, split. Null when there is no coordinate. */
export function ddmParts(
  dd: number,
  axis: Axis,
  minuteDigits = 3,
): DdmParts | null {
  if (!Number.isFinite(dd)) return null
  const factor = 10 ** minuteDigits
  const remaining = Math.round(Math.abs(dd) * 60 * factor) / factor
  const deg = Math.floor(remaining / 60)
  return { deg, min: remaining - deg * 60, hemi: hemisphereFor(dd, axis) }
}

/** Degrees, minutes and decimal seconds, split. Null when there is none. */
export function dmsParts(
  dd: number,
  axis: Axis,
  secondDigits = 1,
): DmsParts | null {
  if (!Number.isFinite(dd)) return null
  const factor = 10 ** secondDigits
  let remaining = Math.round(Math.abs(dd) * 3600 * factor) / factor
  const deg = Math.floor(remaining / 3600)
  remaining -= deg * 3600
  const min = Math.floor(remaining / 60)
  return { deg, min, sec: remaining - min * 60, hemi: hemisphereFor(dd, axis) }
}

/**
 * Degrees / minutes / seconds, e.g. `27° 59' 16.3" N`.
 *
 * Rounds once on total seconds so a value like 59'59.98" carries into the next
 * minute instead of rendering the impossible `59' 60.0"`.
 */
export function toDMS(dd: number, axis: Axis, secondDigits = 1): string {
  const p = dmsParts(dd, axis, secondDigits)
  if (!p) return ''
  return `${p.deg}° ${p.min}' ${p.sec.toFixed(secondDigits)}" ${p.hemi}`
}

/** Degrees / decimal minutes, e.g. `27° 59.272' N`. */
export function toDDM(dd: number, axis: Axis, minuteDigits = 3): string {
  const p = ddmParts(dd, axis, minuteDigits)
  if (!p) return ''
  return `${p.deg}° ${p.min.toFixed(minuteDigits)}' ${p.hemi}`
}

/**
 * Which of the three ways a position can be written. Structurally the same as
 * `CoordFormat` in `useCoordFormat`, declared here so the maths does not have
 * to import a store to print a number.
 */
export type CoordStyle = 'dd' | 'ddm' | 'dms'

/**
 * A whole position, written the way this crew reads positions.
 *
 * One function rather than a pair of calls at each site, because a position is
 * read as one thing — and because the two halves were being formatted
 * independently in four places, which is how a latitude ends up in DDM beside
 * a longitude in DD. Empty string for a position that is not one, so a caller
 * with nothing to show gets nothing rather than "NaN° NaN".
 */
export function formatPosition(
  lat: number,
  lon: number,
  style: CoordStyle = 'ddm',
): string {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return ''
  return [formatAxis(lat, 'lat', style), formatAxis(lon, 'lon', style)].join(style === 'dd' ? ', ' : '  ')
}

/** Half a position, for the one screen that has a box for each half. */
export function formatAxis(dd: number, axis: Axis, style: CoordStyle): string {
  return style === 'dd' ? toDD(dd) : style === 'dms' ? toDMS(dd, axis) : toDDM(dd, axis)
}

/** Normalise longitude into [-180, 180). */
export function wrapLon(lon: number): number {
  return ((((lon + 180) % 360) + 360) % 360) - 180
}

const LAT_BANDS = 'CDEFGHJKLMNPQRSTUVWX'

/** MGRS latitude band letter, or '' outside the UTM domain. */
export function latBand(lat: number): string {
  if (!Number.isFinite(lat) || lat < -80 || lat > 84) return ''
  // Band X is 12° tall rather than 8°, so it does not fall out of the formula.
  if (lat >= 72) return 'X'
  return LAT_BANDS.charAt(Math.floor((lat + 80) / 8))
}

/**
 * UTM zone number, honouring the two historical exceptions: south-west Norway
 * widens zone 32V, and Svalbard redraws zones 31X–37X.
 */
export function utmZone(lat: number, lon: number): number {
  const l = wrapLon(lon)
  let zone = Math.floor((l + 180) / 6) + 1
  const band = latBand(lat)

  if (band === 'V' && l >= 3 && l < 12) zone = 32

  if (band === 'X') {
    if (l >= 0 && l < 9) zone = 31
    else if (l >= 9 && l < 21) zone = 33
    else if (l >= 21 && l < 33) zone = 35
    else if (l >= 33 && l < 42) zone = 37
  }

  return zone
}

/**
 * Forward UTM projection on WGS-84, e.g. `17R 356421 3096502`.
 * Returns '' outside the UTM domain (below 80°S or above 84°N).
 */
export function toUTM(lat: number, lon: number): string {
  const u = utmParts(lat, lon)
  if (!u) return ''
  return `${u.zone}${u.band} ${Math.round(u.easting)} ${Math.round(u.northing)}`
}

/** The UTM projection unrounded, or null outside the UTM domain. */
export function utmParts(
  lat: number,
  lon: number,
): { zone: number; band: string; easting: number; northing: number } | null {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
  const band = latBand(lat)
  if (band === '') return null

  const l = wrapLon(lon)
  const a = 6378137.0
  const f = 1 / 298.257223563
  const e2 = f * (2 - f)
  const ep2 = e2 / (1 - e2)
  const k0 = 0.9996
  const rad = Math.PI / 180

  const zone = utmZone(lat, l)
  const lonOrigin = (zone - 1) * 6 - 180 + 3

  const latR = lat * rad
  const lonR = l * rad
  const lonOR = lonOrigin * rad

  const N = a / Math.sqrt(1 - e2 * Math.sin(latR) ** 2)
  const T = Math.tan(latR) ** 2
  const C = ep2 * Math.cos(latR) ** 2
  const A = Math.cos(latR) * (lonR - lonOR)

  const M =
    a *
    ((1 - e2 / 4 - (3 * e2 * e2) / 64 - (5 * e2 ** 3) / 256) * latR -
      ((3 * e2) / 8 + (3 * e2 * e2) / 32 + (45 * e2 ** 3) / 1024) *
        Math.sin(2 * latR) +
      ((15 * e2 * e2) / 256 + (45 * e2 ** 3) / 1024) * Math.sin(4 * latR) -
      ((35 * e2 ** 3) / 3072) * Math.sin(6 * latR))

  const easting =
    k0 *
      N *
      (A +
        ((1 - T + C) * A ** 3) / 6 +
        ((5 - 18 * T + T * T + 72 * C - 58 * ep2) * A ** 5) / 120) +
    500000

  let northing =
    k0 *
    (M +
      N *
        Math.tan(latR) *
        ((A * A) / 2 +
          ((5 - T + 9 * C + 4 * C * C) * A ** 4) / 24 +
          ((61 - 58 * T + T * T + 600 * C - 330 * ep2) * A ** 6) / 720))

  if (lat < 0) northing += 10000000

  return { zone, band, easting, northing }
}

// 100 km square letters, AA scheme (WGS-84). I and O are never used.
const USNG_COLS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'
const USNG_ROWS = 'ABCDEFGHJKLMNPQRSTUV'

/**
 * US National Grid (same grid as MGRS), e.g. `17R LL 56421 96502`.
 * Digits are **truncated**, not rounded, as the grid standard requires: a
 * reference names the square the point is in, and rounding can name the next
 * square over. `digits` per axis: 5 = 1 m, 4 = 10 m, 3 = 100 m.
 * Returns '' outside the UTM domain (the polar UPS areas are not covered).
 */
export function toUSNG(lat: number, lon: number, digits = 5): string {
  const u = utmParts(lat, lon)
  if (!u) return ''
  const set = ((u.zone - 1) % 3) // column letters repeat every 3 zones
  const colIdx = Math.floor(u.easting / 100000) - 1 // 1..8 → 0..7
  if (colIdx < 0 || colIdx > 7) return ''
  const col = USNG_COLS.charAt(set * 8 + colIdx)
  const rowOffset = u.zone % 2 === 0 ? 5 : 0 // even zones start at F
  const row = USNG_ROWS.charAt(
    (Math.floor(u.northing / 100000) + rowOffset) % 20,
  )
  const scale = 10 ** (5 - digits)
  const pad = (v: number) =>
    String(Math.floor((v % 100000) / scale)).padStart(digits, '0')
  return `${u.zone}${u.band} ${col}${row} ${pad(u.easting)} ${pad(u.northing)}`
}
