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

/** Decimal degrees, or NaN when the boxes do not say one position. */
export function readBoxes(b: Boxes, axis: Axis, format: CoordFormat): number {
  if (format === 'dd') return parseCoord(b.a.trim(), axis)
  if (b.a.trim() === '' || b.hemi === '') return NaN
  const parts = format === 'ddm' ? [b.a, b.b] : [b.a, b.b, b.c]
  return parseCoord(parts.map((p) => p.trim()).filter((p) => p !== '').join(' ') + ' ' + b.hemi, axis)
}
