import { expect, it } from 'vitest'
import { commandConditions, type CommandHour } from './commandConditions'

const NOW = Date.parse('2026-12-01T15:20:00Z')
const hour = (h: number, over: Partial<CommandHour>): CommandHour => ({
  valid_time: `2026-12-01T${String(h).padStart(2, '0')}:00:00+00:00`, source_name: 'NOAA', is_manual_override: false,
  wind_speed_kts: null, wind_direction: null, wind_gust_kts: null, wave_height_ft: null, wave_period_sec: null,
  current_speed_kts: null, current_direction: null, water_temp_f: null, visibility_nm: null, ...over,
})

it('takes each value from the newest hour that has it, with that hour', () => {
  const c = commandConditions([
    hour(13, { wind_speed_kts: 8, water_temp_f: 59 }),
    // Postgres sends numeric as text.
    hour(14, { wind_speed_kts: '12.5', wind_direction: '225', wind_gust_kts: 18, wave_height_ft: 3, current_speed_kts: 0, source_name: 'buoy 42035', is_manual_override: true }),
  ], NOW)!
  expect(c.wind).toEqual({ kts: 12.5, fromDeg: 225, gustKts: 18, atMs: Date.parse('2026-12-01T14:00:00Z') })
  // 59 °F is 15 °C.
  expect(c.waterTemp).toEqual({ c: 15, atMs: Date.parse('2026-12-01T13:00:00Z') })
  expect(c.current).toMatchObject({ kts: 0, towardDeg: null })
  expect(c.visibility).toBeNull()
  expect(c.sources).toEqual(['buoy 42035', 'NOAA'])
  expect(c.typed).toBe(true)
})

it('leaves out what is too old, ahead of now, or taken back', () => {
  expect(commandConditions([hour(10, { wind_speed_kts: 30, water_temp_f: 50 })], NOW)).toMatchObject({ wind: null, waterTemp: { c: 10 } })
  expect(commandConditions([hour(2, { water_temp_f: 50 })], NOW)).toBeNull()
  expect(commandConditions([hour(16, { wind_speed_kts: 30 })], NOW)).toBeNull()
  expect(commandConditions([hour(14, { wind_speed_kts: 30, deleted_at: '2026-12-01T15:00:00Z' })], NOW)).toBeNull()
  expect(commandConditions([hour(14, {})], NOW)).toBeNull()
  expect(commandConditions([], NOW)).toBeNull()
})
