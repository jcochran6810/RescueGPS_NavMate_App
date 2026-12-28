import { ddmParts, dmsParts, parseCoord, toDD, type Axis } from '@/lib/coords'
import type { CoordFormat } from '@/store/useCoordFormat'

/**
 * The boxes a typed position is laid out in, and what they add up to.
 *
 * Nothing here decides what a coordinate is: the boxes are joined into the one
 * canonical string `parseCoord` accepts. The one rule of its own is about the
 * N/S and E/W buttons: a position with no button pressed is not a position.
 * They used to start on N and E, so "94 48.7" off a Gulf Coast radio was saved
 * in Asia.
 */
export interface Boxes {
  /** Degrees for every format; the whole signed value in DD. */
  a: string
  /** Minutes, where the format has them. */
  b: string
  /** Seconds, in DMS only. */
  c: string
  /** '' until it is known. */
  hemi: string
}

export const EMPTY_BOXES: Boxes = { a: '', b: '', c: '', hemi: '' }

/** Which side of the equator and of Greenwich a position is on. */
export interface Hemispheres {
  lat: 'N' | 'S'
  lon: 'E' | 'W'
}

export function hemispheresAt(p: { lat: number; lon: number } | null | undefined): Hemispheres | null {
  if (!p || !Number.isFinite(p.lat) || !Number.isFinite(p.lon)) return null
  return { lat: p.lat < 0 ? 'S' : 'N', lon: p.lon < 0 ? 'W' : 'E' }
}

/** The boxes a value fills, in the format being shown. */
export function explodeCoord(dd: number, axis: Axis, format: CoordFormat): Boxes {
  if (!Number.isFinite(dd)) return EMPTY_BOXES
  if (format === 'dd') return { ...EMPTY_BOXES, a: toDD(dd) }
  if (format === 'ddm') {
    const p = ddmParts(dd, axis)
    return p ? { a: String(p.deg), b: p.min.toFixed(3), c: '', hemi: p.hemi } : EMPTY_BOXES
  }
  const p = dmsParts(dd, axis)
  return p ? { a: String(p.deg), b: String(p.min), c: p.sec.toFixed(1), hemi: p.hemi } : EMPTY_BOXES
}

/** Something has been typed (a pressed button alone does not count). */
export function hasText(b: Boxes, format: CoordFormat): boolean {
  return (format === 'dd' ? [b.a] : format === 'ddm' ? [b.a, b.b] : [b.a, b.b, b.c]).some((x) => x.trim() !== '')
}

/** Numbers are in, but N/S or E/W has not been said. */
export function needsHemisphere(b: Boxes, format: CoordFormat): boolean {
  return format !== 'dd' && b.hemi === '' && hasText(b, format)
}

/** The numbers in the boxes, one a box. A comma there can only be the decimal mark: some phones have no point on their number keys. */
const numbers = (b: Boxes, format: CoordFormat) =>
  (format === 'ddm' ? [b.a, b.b] : [b.a, b.b, b.c]).map((p) => p.trim().replace(',', '.'))

/** Degrees with nothing after them are half a position, not one 48 NM away. */
const missing = (parts: string[]): string[] => {
  const last = parts.length - 1 - [...parts].reverse().findIndex((p) => p !== '')
  const whole = !/\.\d/.test(parts[last] ?? '')
  return ['degrees', 'minutes', 'seconds'].filter((_, i) => i < parts.length && parts[i] === '' && (i < last || whole))
}

/**
 * Decimal degrees, or NaN when the boxes do not say one position. Seconds with
 * the minutes left out would be read as minutes, and two numbers in one box as
 * the next box's.
 */
export function readBoxes(b: Boxes, axis: Axis, format: CoordFormat): number {
  if (format === 'dd') return parseCoord(b.a.trim(), axis)
  const parts = numbers(b, format)
  if (b.hemi === '' || missing(parts).length > 0) return NaN
  const used = parts.filter((p) => p !== '')
  if (!used.every((p) => /^\d+(\.\d*)?$/.test(p))) return NaN
  return parseCoord(used.join(' ') + ' ' + b.hemi, axis)
}

/** Why what is typed on this axis is not a position yet, in plain words. */
export function whyNotRead(b: Boxes, axis: Axis, format: CoordFormat): string {
  const name = axis === 'lat' ? 'latitude' : 'longitude'
  if (needsHemisphere(b, format)) return `Press ${axis === 'lat' ? 'N or S' : 'E or W'} to finish the ${name}.`
  if (format === 'dd' && b.a.includes(',')) return 'Use a point, not a comma, for the decimals.'
  const left = format === 'dd' ? [] : missing(numbers(b, format))
  if (left.length > 0) return `Type the ${left.join(' and the ')} too, 0 if there are none.`
  return `This is not a ${name}. Check the ${format === 'dd' ? 'number' : 'degrees and minutes'}.`
}
