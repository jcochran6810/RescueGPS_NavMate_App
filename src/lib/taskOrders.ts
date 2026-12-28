/**
 * What command writes into a task's `instructions`.
 *
 * RescueGPS puts the track it worked out there as one line,
 * `@track: {"type":"LineString","coordinates":[[lon,lat],…]}`, next to
 * `@pattern_code:`, `@citation:` and `@auto_pilot:` lines and the words the
 * planner typed. The crew must see the words, and the line on the map; never
 * the block itself. (Writers: services/searchPatternPersistence.js and
 * AssignmentAuthorPanel.jsx in rescuegps-navigator-pro.)
 */
import type { LatLon } from '@/lib/search'

export const TRACK_UNREADABLE = 'The search track could not be read. Ask command.'

export interface TaskOrders {
  /** What the planner wrote, without the lines meant for a computer. */
  notes: string
  /** Command's own track, start point first. */
  track: LatLon[] | null
  /** There is a track, and it cannot be read. */
  unreadable: boolean
}

const KNOWN_LINE = /^\s*@(track|pattern_code|citation|auto_pilot)\s*:/i
/** A machine line of a kind this app does not know yet: `@name: {…}` or `[…]`. */
const OTHER_BLOCK = /^\s*@\w+\s*:\s*[{[]/

export function readOrders(instructions: string | null | undefined): TaskOrders {
  const lines = (instructions ?? '').split('\n')
  const block = lines.find((l) => /^\s*@track\s*:/i.test(l))
  const track = block ? readTrack(block.slice(block.indexOf(':') + 1)) : null
  return {
    notes: lines.filter((l) => !KNOWN_LINE.test(l) && !OTHER_BLOCK.test(l)).join('\n').trim(),
    track,
    unreadable: !!block && !track,
  }
}

function readTrack(json: string): LatLon[] | null {
  let g: { type?: unknown; coordinates?: unknown } | null
  try {
    g = JSON.parse(json) as typeof g
  } catch {
    return null
  }
  if (g?.type !== 'LineString' || !Array.isArray(g.coordinates) || g.coordinates.length < 2) return null
  const points: LatLon[] = []
  for (const c of g.coordinates as unknown[]) {
    const [lon, lat] = Array.isArray(c) ? (c as unknown[]) : []
    // One bad point and the line is not the one command drew.
    if (typeof lat !== 'number' || typeof lon !== 'number' || !(Math.abs(lat) <= 90) || !(Math.abs(lon) <= 180)) {
      return null
    }
    points.push({ lat, lon })
  }
  return points
}
