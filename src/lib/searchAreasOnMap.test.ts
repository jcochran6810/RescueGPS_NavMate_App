import { describe, expect, it } from 'vitest'
import { buildIncidentLayer, runAreasFor, type FieldAssignment, type SearchArea } from './command'

const box = (lon: number, from = 0) => {
  const c = [[lon, 29], [lon + 0.1, 29], [lon + 0.1, 29.1], [lon, 29.1]]
  const ring = [...c.slice(from), ...c.slice(0, from)]
  return { type: 'Polygon', coordinates: [[...ring, ring[0]]] }
}
const area = (id: string, over: Partial<SearchArea> = {}): SearchArea => ({
  id, incident_id: 'inc', name: id, area_type: 'primary', polygon: box(-94), coordinates: null, status: 'pending', priority: 1, source: 'open_water', ...over,
})
const task = (over: Partial<FieldAssignment> = {}) =>
  ({ id: 't', incident_id: 'inc', title: 'Task 1', segment_geom: box(-94, 2), status: 'assigned', priority: 'normal', created_at: '2026-12-01T10:00:00Z', ...over }) as FieldAssignment
const labels = (areas: SearchArea[], assignments: FieldAssignment[] = [], drift?: { id: string; ring: { lat: number; lon: number }[]; label: string }[]) =>
  buildIncidentLayer({ areas, assignments, drift, hazards: [], lkp: null, userId: 'me', unitId: null, nowMs: 0 }).areas.map((a) => a.label)

it("draws command's open-water areas, says what is done, and leaves out what was taken back", () => {
  expect(labels([area('A'), area('B', { polygon: box(-93), status: 'completed' }), area('C', { deleted_at: '2026-12-01T10:00:00Z' })])).toEqual(['A', 'B · Searched'])
})

it('an area that is also a task is drawn once, whatever corner it starts at', () => {
  expect(labels([area('A', { status: 'in_progress' }), area('B', { polygon: box(-93) })], [task()])).toEqual(['B', 'Task 1 · Searching'])
  // A task command took back does not hide the area.
  expect(labels([area('A')], [task({ status: 'cancelled' } as never)])).toEqual(['A'])
})

it('drift areas lie under everything else', () => {
  expect(labels([area('A')], [], [{ id: 'd', ring: [], label: 'Drift 50%' }])).toEqual(['Drift 50%', 'A'])
})

describe('the two areas of a drift run that command sent', () => {
  // As command names them (searchFirstStore.searchFirstRows): one row a piece, the largest first.
  const piece = (id: string, which: 'first' | 'wide', part: string, lon: number) =>
    area(id, {
      source: 'search_first', area_type: which === 'first' ? 'primary' : 'expanded', polygon: box(lon),
      name: `${which === 'first' ? 'Search first (50 % of the run)' : 'Wide area (95 % of the run)'}, 31 Dec 21:32 UTC${part}`,
    })
  const sent = [piece('f1', 'first', ', part 1 of 2', -94), piece('f2', 'first', ', part 2 of 2', -93), piece('w', 'wide', '', -92)]
  const layer = (areas: SearchArea[]) => buildIncidentLayer({ areas, assignments: [], hazards: [], lkp: null, userId: 'me', unitId: null, nowMs: 0 }).areas

  it('say which is which, and each is named once', () => {
    expect(layer([...sent, area('A', { polygon: box(-91) })]).map((a) => [a.run, a.label])).toEqual([
      ['first', 'Search first (50 % of the run), 31 Dec 21:32 UTC'], ['first', ''], ['wide', 'Wide area (95 % of the run), 31 Dec 21:32 UTC'], [undefined, 'A'],
    ])
  })
  it('the time they are for; nothing when none were sent, or they were taken back', () => {
    expect(runAreasFor([area('A'), ...sent])).toBe('31 Dec 21:32 UTC')
    expect(runAreasFor([area('A'), ...sent.map((a) => ({ ...a, deleted_at: '2026-12-31T22:00:00Z' }))])).toBeNull()
  })
})
