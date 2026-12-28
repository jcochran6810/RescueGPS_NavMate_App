import { expect, it } from 'vitest'
import { buildIncidentLayer, type FieldAssignment, type SearchArea } from './command'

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
