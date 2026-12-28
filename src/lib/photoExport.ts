/**
 * Photos to hand on, to the police or a family liaison: each with a strip
 * under it that says what it is, where and when it was recorded, and the
 * crew's note. A photo has no place or time of its own in this app, so the
 * strip says whose they are: the waypoint's, or the clue's.
 */
import { estimateWords } from '@/lib/clues'
import { formatPosition } from '@/lib/coords'
import { CLUE_LABEL } from '@/lib/otherCrews'
import type { CluePayload, SarRecord, Waypoint } from '@/lib/types'
import type { CoordFormat } from '@/store/useCoordFormat'

export interface PhotoToSave {
  path: string
  title: string
  /** What the position and the time belong to. */
  of: 'waypoint' | 'clue'
  lat: number | null
  lon: number | null
  /** What is known about how good the position is. */
  quality: string | null
  /** When the waypoint or clue was recorded, ISO. */
  at: string
  note: string
  /** "2 of 3", where the waypoint has more than one. */
  count: string | null
}

export const waypointPhotos = (w: Waypoint): PhotoToSave[] =>
  w.photos.map((path, i) => ({
    path, title: w.name, of: 'waypoint', lat: w.lat, lon: w.lon, quality: null, at: w.created_at, note: w.note,
    count: w.photos.length > 1 ? `${i + 1} of ${w.photos.length}` : null,
  }))

export function cluePhotos(c: SarRecord): PhotoToSave[] {
  const p = c.payload as CluePayload
  if (c.kind !== 'clue' || !p.photo_path) return []
  return [{
    path: p.photo_path, title: `Clue: ${CLUE_LABEL[p.clue_type] ?? p.clue_type}`, of: 'clue', lat: c.lat, lon: c.lon,
    quality: estimateWords(p) ?? (p.accuracy_m != null ? `GPS, within ${Math.round(p.accuracy_m)} m` : null),
    at: c.recorded_at, note: c.note ?? '', count: null,
  }]
}

/** The words of the strip, a line each. Decimal degrees always, beside the crew's own format. */
export function stripLines(p: PhotoToSave, format: CoordFormat): string[] {
  const at = new Date(p.at)
  const place =
    p.lat === null || p.lon === null
      ? 'No position was recorded'
      : [
          `Position: ${formatPosition(p.lat, p.lon, format)}`,
          format === 'dd' ? null : `(${formatPosition(p.lat, p.lon, 'dd')})`,
          'WGS\u00a084',
        ].filter(Boolean).join(' ')
  return [
    p.count ? `${p.title}, photo ${p.count}` : p.title,
    p.quality ? `${place}. ${p.quality}` : place,
    `Recorded: ${at.toISOString().slice(0, 16).replace('T', ' ')} UTC (${at.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })} on this phone)`,
    ...p.note.split('\n').map((l) => l.trim()).filter(Boolean).map((l, i) => (i === 0 ? `Note: ${l}` : l)),
    `Position and time are those of the ${p.of}, not read from the photo. Saved from RescueGPS NavMate.`,
  ]
}

/** `lines` broken so that none is wider than `width`. A word too long for a line is cut. */
export function wrap(lines: string[], width: number, measure: (s: string) => number): string[] {
  const out: string[] = []
  for (const line of lines) {
    let now = ''
    for (let word of line.split(' ')) {
      const next = now ? `${now} ${word}` : word
      if (measure(next) <= width) {
        now = next
        continue
      }
      if (now) out.push(now)
      while (word.length > 1 && measure(word) > width) {
        let n = word.length - 1
        while (n > 1 && measure(word.slice(0, n)) > width) n--
        out.push(word.slice(0, n))
        word = word.slice(n)
      }
      now = word
    }
    out.push(now)
  }
  return out
}

/** The photo with its strip, as base64 JPEG. No side of the photo is longer than `maxEdge`. */
export async function withStrip(photo: Blob, lines: string[], maxEdge: number): Promise<string> {
  const url = URL.createObjectURL(photo)
  try {
    const img = new Image()
    img.src = url
    await img.decode()
    const by = Math.min(1, maxEdge / Math.max(img.naturalWidth, img.naturalHeight))
    // A very small picture still gets words that can be read.
    const width = Math.max(480, Math.round(img.naturalWidth * by))
    const w = Math.round(img.naturalWidth * by)
    const h = Math.round(img.naturalHeight * by)
    const canvas = document.createElement('canvas')
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('This phone cannot draw the photo')
    const size = Math.max(14, Math.round(width / 48))
    const font = (i: number) => `${i === 0 ? '700' : '400'} ${size}px system-ui, sans-serif`
    ctx.font = font(0)
    const text = wrap(lines, width - 2 * size, (s) => ctx.measureText(s).width)
    const step = Math.round(size * 1.4)
    canvas.width = width
    canvas.height = h + text.length * step + 2 * size
    ctx.fillStyle = '#fff'
    ctx.fillRect(0, 0, canvas.width, canvas.height)
    ctx.drawImage(img, Math.round((width - w) / 2), 0, w, h)
    ctx.fillStyle = '#000'
    ctx.textBaseline = 'top'
    text.forEach((t, i) => {
      ctx.font = font(i)
      ctx.fillText(t, size, h + size + i * step)
    })
    return canvas.toDataURL('image/jpeg', 0.9).split(',')[1]
  } finally {
    URL.revokeObjectURL(url)
  }
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)

/** All of them in one file any browser opens and prints, one to a page. */
export function photoPage(photos: { jpeg: string; lines: string[] }[], left: string | null): string {
  return (
    '<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">' +
    '<title>Photos from RescueGPS NavMate</title><style>body{margin:0;font-family:sans-serif}p{margin:1em}' +
    'img{display:block;max-width:100%;margin:0 auto 2em}@media print{img{max-height:96vh;margin:0 auto;break-after:page}}</style></head><body>\n' +
    `<p>${photos.length} photo${photos.length === 1 ? '' : 's'}.${left ? ` ${esc(left)}` : ''} They may be smaller here than the originals, which stay in the account they came from.</p>\n` +
    photos.map((p) => `<img alt="${esc(p.lines.join('. '))}" src="data:image/jpeg;base64,${p.jpeg}">`).join('\n') +
    '\n</body></html>\n'
  )
}
