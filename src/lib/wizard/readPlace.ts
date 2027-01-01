/**
 * Finding a position in words somebody was given: a radio message, a text, a
 * chart link. This file only finds where the latitude and the longitude are
 * written; what they say is read by `parseCoord`, the app's one strict reader.
 *
 * It never picks between two readings. Text that could mean two places, or
 * that has a loose number touching the position ("Unit 7 29 20.5 N"), gives
 * no position and says why, so the crew types it in the boxes.
 */
import { parseCoord } from '@/lib/coords'

export interface PlaceRead {
  place: { lat: number; lon: number } | null
  /** The text without the position, or all of it when there is none. */
  words: string
  /** There are numbers that look like a position, and why they were not used. */
  problem: string | null
}

const bare = (t: string) => t.replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLowerCase()

/**
 * Is this nothing but the words of the answer before, which stood in the box
 * when it opened? Then they were said about another place, and do not go along
 * with a position given now.
 */
export const onlyOldWords = (said: string, before: string): boolean => bare(before) !== '' && bare(said) === bare(before)

const DIGITS = String.raw`\d{1,3}`
/** Between degrees, minutes and seconds. */
const GAP = String.raw`(?:\s?[°:'-]\s?|\s)`
const WHOLE = String.raw`${DIGITS}(?:${GAP}\d{1,2}){1,2}(?:\.\d+)?\s?["']{0,2}|${DIGITS}\.\d+\s?°?`
const BETWEEN = String.raw`[\s,;/]*`
const STYLES = [
  // N29 20.472 W094 42.630
  new RegExp(String.raw`([NS])\s?(${WHOLE})${BETWEEN}([EW])\s?(${WHOLE})`, 'g'),
  // 29 20.5 N 94 42.6 W
  new RegExp(String.raw`(${WHOLE})\s?([NS])(?![A-Z])${BETWEEN}(${WHOLE})\s?([EW])(?![A-Z])`, 'g'),
]
/** Decimal degrees with no letters: both halves with two decimals or more, which wind and wave heights do not have. */
const DECIMAL = /([+-]?\d{1,2}\.\d{2,})\s?°?\s*[,;/ ]\s*([+-]?\d{1,3}\.\d{2,})\s?°?/g

/** One dash, one degree sign, one prime. The same length, so places in the text still match. */
const plain = (t: string) =>
  t
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u00ba\u02da]/g, '\u00b0')
    .replace(/[\u2033\u201c\u201d]/g, '"')
    .replace(/[\u2032\u2018\u2019]/g, "'")
    .replace(/[\s\u200b\ufeff]/g, ' ')
    .toUpperCase()

const parts = (half: string) => (half.match(/\d+(?:\.\d+)?/g) ?? []).length

interface Found {
  from: number
  to: number
  lat: number
  lon: number
}

function find(text: string): { found: Found[]; loose: boolean } {
  const found: Found[] = []
  let loose = false
  const take = (from: number, whole: string, latText: string, lonText: string) => {
    const to = from + whole.trimEnd().length
    // A number that touches it could be part of it.
    const touched = /[\d.][\s,:;/°'"-]*$/.test(text.slice(0, from)) || /^[\s:°'"-]*\d/.test(text.slice(to))
    const [lat, lon] = [parseCoord(latText.trim(), 'lat'), parseCoord(lonText.trim(), 'lon')]
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return
    if (touched || parts(latText) !== parts(lonText)) loose = true
    else found.push({ from, to, lat, lon })
  }
  const [front, behind] = STYLES
  // N or S as the end of a word is no letter of a position. (No lookbehind: a phone with iOS 16.3 or older can not load a file with one.)
  for (const m of text.matchAll(front)) if (!/[A-Z]$/.test(text.slice(0, m.index))) take(m.index, m[0], `${m[1]} ${m[2]}`, `${m[3]} ${m[4]}`)
  for (const m of text.matchAll(behind)) take(m.index, m[0], `${m[1]} ${m[2]}`, `${m[3]} ${m[4]}`)
  for (const m of text.matchAll(DECIMAL)) {
    // "27.55, 82.60 W": the letter says which side, and the numbers alone would say the other.
    if (/(?:^|[^A-Z])(?:N(?:ORTH)?|S(?:OUTH)?|E(?:AST)?|W(?:EST)?)[\s:]*$/.test(text.slice(0, m.index)) || /^[\s,°]*(?:N(?:ORTH)?|S(?:OUTH)?|E(?:AST)?|W(?:EST)?)(?![A-Z])/.test(text.slice(m.index + m[0].trimEnd().length))) loose = true
    else take(m.index, m[0], m[1], m[2])
  }
  return { found, loose }
}

/** Numbers with a degree sign, or beside N, S, E or W: somebody meant a position. */
const MEANT = /\d\s?°|\d['"]?\s?[NSEW](?![A-Z])|(?:^|[^A-Z])[NSEW]\s?\d{1,3}[\s°.:-]?\d|[+-]?\d{1,3}\.\d{3,}|(?:^|[^\d.])-\d{2,3}\.\d/

export function readPlace(raw: string): PlaceRead {
  const words = raw.trim()
  const text = plain(raw)
  const { found, loose } = find(text)
  const places = found.filter((f, i) => found.findIndex((g) => g.lat === f.lat && g.lon === f.lon) === i)
  if (places.length === 1 && !loose) {
    const [{ from, to, lat, lon }] = places
    const rest = `${raw.slice(0, from)} ${raw.slice(to)}`.replace(/\s+/g, ' ').replace(/,(\s*,)+/g, ',').replace(/^[\s,.;:-]+|[\s,;:-]+$/g, '')
    return { place: { lat, lon }, words: rest, problem: null }
  }
  const problem =
    places.length > 1
      ? 'There is more than one position in this, or it can be read two ways. Type the right one in the boxes.'
      : loose || MEANT.test(text)
        ? 'The numbers in this could not be read as one position for sure. Type it in the boxes.'
        : null
  return { place: null, words, problem }
}
