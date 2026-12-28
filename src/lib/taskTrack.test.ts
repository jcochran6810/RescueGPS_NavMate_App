import { describe, expect, it } from 'vitest'
import { taskPlace, taskPlan } from './taskTrack'
import { readOrders } from './taskOrders'
import { buildIncidentLayer, type FieldAssignment } from './command'

/** What RescueGPS writes (services/searchPatternPersistence.js), copied out by hand. */
const FROM_COMMAND = [
  '@citation: IAMSAR Vol II § 5',
  '@auto_pilot: search-pattern-v1',
  '@pattern_code: CL',
  'Stay south of the jetty.',
  '@coxswain will meet you at the buoy.',
  '@track: {"type":"LineString","coordinates":[[-94.8,29.3],[-94.78,29.3],[-94.78,29.31],[-94.8,29.31]]}',
].join('\n')

/**
 * 2 NM east to west and 1 NM north to south, south-west corner 29 N 95 W.
 * 1 NM is 1/60 of a degree of latitude; of longitude, 1/(60 × cos 29°) = 0.0190559°.
 */
const LON_NM = 0.0190559
const BOX = {
  type: 'Polygon',
  coordinates: [[
    [-95, 29],
    [-95 + 2 * LON_NM, 29],
    [-95 + 2 * LON_NM, 29 + 1 / 60],
    [-95, 29 + 1 / 60],
    [-95, 29],
  ]],
}

function task(over: Partial<FieldAssignment> = {}): FieldAssignment {
  return {
    id: 'a1', incident_id: 'inc', asset_id: 'unit-1', assigned_user_id: null, created_by: 'ic',
    title: 'Box 4', instructions: null, segment_geom: null, pattern_type: null, track_spacing_m: null,
    target_speed_kts: null, priority: 'normal', status: 'assigned',
    created_at: '2026-12-28T10:00:00Z', updated_at: '2026-12-28T10:00:00Z',
    ...over,
  }
}

describe('reading the orders', () => {
  it('shows the words, takes the track, and keeps every line a person wrote', () => {
    const o = readOrders(FROM_COMMAND)
    expect(o.notes).toBe('Stay south of the jetty.\n@coxswain will meet you at the buoy.')
    expect(o.track).toHaveLength(4)
    // Longitude is first in the block. Swapped, this would be in the Antarctic.
    expect(o.track?.[0]).toEqual({ lat: 29.3, lon: -94.8 })
    expect(o.unreadable).toBe(false)
  })

  it('says when the track cannot be read, and never shows the block', () => {
    for (const bad of [
      '{"type":"LineString","coordinates":[[-94.8,29.3],[-94.78,',
      '{"type":"LineString","coordinates":[[-94.8,29.3]]}',
      '{"type":"LineString","coordinates":[[-94.8,29.3],[-94.78,null]]}',
      '{"type":"LineString","coordinates":[[29.3,-94.8],[29.3,-94.78]]}',
      '{"type":"Point","coordinates":[-94.8,29.3]}',
    ]) {
      const a = task({ instructions: `Go slow.\n@track: ${bad}`, segment_geom: BOX, pattern_type: 'parallel', track_spacing_m: 926 })
      const o = readOrders(a.instructions)
      expect(o).toEqual({ notes: 'Go slow.', track: null, unreadable: true })
      // Not replaced by legs of our own: command drew something else.
      expect(taskPlan(a)).toBeNull()
    }
  })

  it('hides a block of a kind it does not know', () => {
    expect(readOrders('Hold here.\n@zones: [{"a":1}]').notes).toBe('Hold here.')
  })
})

describe('the legs of a task', () => {
  it("runs command's own line when there is one", () => {
    const p = taskPlan(task({ instructions: FROM_COMMAND }))!
    expect(p.from).toBe('command')
    expect(p.points).toHaveLength(4)
    // Leg 2 goes north: 0.01 degree of latitude is 0.6 NM.
    expect(p.legs[1].courseDeg).toBeCloseTo(0, 3)
    expect(p.legs[1].lengthNM).toBeCloseTo(0.6, 2)
  })

  it('lays a parallel track along the long side: 2 legs of 2 NM and a link of 0.5 NM', () => {
    const p = taskPlan(task({ segment_geom: BOX, pattern_type: 'parallel', track_spacing_m: 926 }))!
    expect(p.from).toBe('phone')
    expect(p.legs.map((l) => Math.round(l.lengthNM * 100) / 100)).toEqual([2, 0.5, 2])
    expect(p.totalNM).toBeCloseTo(4.5, 1)
    // Half a spacing in from the edge.
    expect(p.points[0].lat).toBeCloseTo(29 + 0.25 / 60, 5)
  })

  it('lays a creeping line across it: 4 legs of 1 NM and 3 links of 0.5 NM', () => {
    const p = taskPlan(task({ segment_geom: BOX, pattern_type: 'creeping-line', track_spacing_m: 926 }))!
    expect(p.legs.map((l) => Math.round(l.lengthNM * 100) / 100)).toEqual([1, 0.5, 1, 0.5, 1, 0.5, 1])
  })

  it('keeps every parallel leg inside a triangle', () => {
    const triangle = { type: 'Polygon', coordinates: [[[-95, 29], [-95 + 4 * LON_NM, 29], [-95, 29 + 2 / 60], [-95, 29]]] }
    const p = taskPlan(task({ segment_geom: triangle, pattern_type: 'parallel', track_spacing_m: 926 }))!
    for (const q of p.points) {
      const x = (q.lon + 95) / LON_NM
      const y = (q.lat - 29) * 60
      expect(x).toBeGreaterThan(-0.01)
      expect(y).toBeGreaterThan(-0.01)
      expect(x / 4 + y / 2).toBeLessThan(1.01)
    }
  })

  it('starts a square and a sector search in the middle and stays within reach of the edge', () => {
    for (const pattern_type of ['expanding-square', 'sector']) {
      const p = taskPlan(task({ segment_geom: BOX, pattern_type, track_spacing_m: 463 }))!
      expect(p.points[0].lat).toBeCloseTo(29 + 0.5 / 60, 4)
      expect(p.points[0].lon).toBeCloseTo(-95 + LON_NM, 4)
    }
    // The square sets off east and turns right, as command draws its own.
    const square = taskPlan(task({ segment_geom: BOX, pattern_type: 'expanding-square', track_spacing_m: 463 }))!
    expect(square.legs.slice(0, 4).map((l) => Math.round(l.courseDeg) % 360)).toEqual([90, 180, 270, 0])
    // The nearest edge is 0.5 NM off, so that is the length of a sector leg.
    expect(taskPlan(task({ segment_geom: BOX, pattern_type: 'sector' }))!.legs[0].lengthNM).toBeCloseTo(0.5, 2)
  })

  it('lays nothing when the task does not say enough', () => {
    expect(taskPlan(task({ segment_geom: BOX, pattern_type: 'parallel' }))).toBeNull()
    expect(taskPlan(task({ segment_geom: BOX, track_spacing_m: 926 }))).toBeNull()
    expect(taskPlan(task({ pattern_type: 'parallel', track_spacing_m: 926 }))).toBeNull()
    // 1 m apart over a mile: a typing mistake, not a search.
    expect(taskPlan(task({ segment_geom: BOX, pattern_type: 'parallel', track_spacing_m: 1 }))).toBeNull()
  })
})

describe('where to go', () => {
  it('is the start of the legs, else the nearest corner of the area', () => {
    expect(taskPlace(task({ instructions: FROM_COMMAND }), null)).toEqual({ lat: 29.3, lon: -94.8, what: 'start' })
    const north = { lat: 29.1, lon: -95 }
    expect(taskPlace(task({ segment_geom: BOX }), north)).toEqual({ lat: 29 + 1 / 60, lon: -95, what: 'area' })
    expect(taskPlace(task(), north)).toBeNull()
  })
})

it('the map draws the track of a task that has no outline', () => {
  const layer = buildIncidentLayer({
    assignments: [task({ instructions: FROM_COMMAND }), task({ id: 'a2', asset_id: 'other', instructions: FROM_COMMAND })],
    areas: [], hazards: [], lkp: null, userId: 'me', unitId: 'unit-1', nowMs: 0,
  })
  expect(layer.tracks?.map((t) => [t.id, t.mine, t.points.length])).toEqual([['a1', true, 4], ['a2', false, 4]])
})
