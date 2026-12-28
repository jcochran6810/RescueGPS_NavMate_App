import { expect, it } from 'vitest'
import { driftIsOld, driftNow, readDriftRun } from './driftAreas'

const at = (h: number, m = 0) => `2026-12-01T${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:00Z`
const ring = [[-94, 29], [-93.9, 29], [-93.9, 29.1]]
const value = {
  run_id: 'r1', run_at: at(14, 5), lkp: { lat: 29, lng: -94, time: at(12) },
  hours: [{ at: at(15), areas: [{ pct: 50, ring }, { pct: 95, ring }] }, { at: at(14), areas: [{ pct: 50, ring }] }],
}
const ms = (h: number, m = 0) => Date.parse(at(h, m))

it('the hour nearest to now, and nothing outside the run', () => {
  const run = readDriftRun(value)!
  expect(run.hours.map((h) => h.atMs)).toEqual([ms(14), ms(15)])
  expect(run.hours[1].areas[0].ring[0]).toEqual({ lat: 29, lon: -94 })
  expect(driftNow(run, ms(14, 20))?.atMs).toBe(ms(14))
  expect(driftNow(run, ms(14, 40))?.atMs).toBe(ms(15))
  expect(driftNow(run, ms(15, 30))?.atMs).toBe(ms(15))
  expect(driftNow(run, ms(15, 31))).toBeNull()
  expect(driftNow(run, ms(13, 29))).toBeNull()
  // An hour that is missing in the middle is not filled from its neighbour.
  expect(driftNow(readDriftRun({ ...value, hours: [value.hours[1], { at: at(17), areas: value.hours[0].areas }] })!, ms(15, 30))).toBeNull()
})

it('is out of date once command has moved the position or its time', () => {
  const run = readDriftRun(value)!
  expect(driftIsOld(run, { lat: 29, lon: -94, time: at(12) })).toBe(false)
  // 0.001 degree of latitude is 0.06 NM.
  expect(driftIsOld(run, { lat: 29.001, lon: -94, time: at(12) })).toBe(true)
  expect(driftIsOld(run, { lat: 29.0001, lon: -94, time: at(12) })).toBe(false)
  expect(driftIsOld(run, { lat: 29, lon: -94, time: at(11) })).toBe(true)
  expect(driftIsOld(run, null)).toBe(false)
})

it('what it cannot read is nothing, never half a shape', () => {
  for (const bad of [null, undefined, 'x', {}, { ...value, run_at: 'soon' }, { ...value, hours: 'none' }]) expect(readDriftRun(bad)).toBeNull()
  const broken = { at: at(14), areas: [{ pct: 50, ring: [...ring, [-94, 'x']] }, { pct: 0, ring }, { pct: 95, ring: ring.slice(1) }] }
  expect(readDriftRun({ ...value, hours: [broken] })).toBeNull()
  expect(readDriftRun({ ...value, lkp: { lat: 95, lng: 0 } })?.lkp).toBeNull()
})
