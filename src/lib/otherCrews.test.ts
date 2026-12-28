import { expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase', async () => (await import('@/test/fakeServer')).supabaseModule())

import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { OtherCrewsList } from '@/components/OtherCrews'
import { buildIncidentLayer } from '@/lib/command'
import { recordsForSearch } from '@/lib/incident'
import { otherCrewsRecords } from '@/lib/otherCrews'
import { latestConditions } from '@/lib/searchDatum'
import type { SarRecord } from '@/lib/types'

/** Two agencies on one search: each sees what the other found, and works with its own readings. */
const at = (h: number) => `2026-12-01T${String(h).padStart(2, '0')}:00:00.000Z`
const row = (id: string, over: Partial<SarRecord>) =>
  ({ id, client_id: id, user_id: 'u-them', team_id: 'theirs', incident_id: 'inc', kind: 'clue', lat: 29.3, lon: -94.7, recorded_at: at(10), created_at: at(10), updated_at: at(10), payload: {}, note: '', ...over }) as SarRecord

const all = [
  row('ours', { team_id: 'ours', user_id: 'me', payload: { clue_type: 'clothing' } }),
  row('ours-wind', { team_id: 'ours', kind: 'environment', recorded_at: at(9), payload: { wind_kts: 10, wind_from_deg: 180, water_temp_c: 20 } }),
  row('clue', { recorded_at: at(12), payload: { clue_type: 'life_jacket', description: 'orange, small' } }),
  row('wind', { kind: 'environment', recorded_at: at(11), payload: { wind_kts: 15, wind_from_deg: 270, water_temp_c: 5 } }),
  row('lkp', { kind: 'lkp', user_id: 'u-private', team_id: null, recorded_at: at(8), note: 'by the jetty' }),
  row('gone', { deleted_at: at(12), payload: { clue_type: 'debris' } }),
  row('elsewhere', { incident_id: 'other', payload: { clue_type: 'debris' } }),
]
const html = (rows: SarRecord[]) =>
  renderToString(createElement(OtherCrewsList, { rows, nameOf: (id) => (id === 'u-them' ? 'Marine 7' : 'Another crew') })).replace(/<!-- -->/g, '')


it('shows what the other crews on this search recorded, and only that', () => {
  const theirs = otherCrewsRecords(all, 'ours', 'inc')
  expect(theirs.map((r) => r.id)).toEqual(['clue', 'wind', 'lkp'])
  // The same for a crew working without a team.
  expect(otherCrewsRecords(all, null, 'inc').map((r) => r.id)).toEqual(['clue', 'wind', 'ours', 'ours-wind'])
  expect(otherCrewsRecords(all, 'ours', null)).toEqual([])
  const page = html(theirs)
  expect(page).toMatch(/Marine 7/)
  expect(page).toMatch(/Life jacket: orange, small/)
  // Printed in the units a phone starts with.
  expect(page).toMatch(/wind 15(\.0)? kn from W \(270°\), water 41(\.0)? ?°F/)
  expect(page).toMatch(/Last known position\. by the jetty/)
  expect(html([])).toBe('')
})

it('and this crew goes on working with its own readings', () => {
  const { wind, waterTemp } = latestConditions(recordsForSearch(all, 'ours', 'inc'))
  expect(wind?.kts).toBe(10)
  expect(waterTemp?.c).toBe(20)
})

it('every clue on the search is on the chart; one without a position is left off', () => {
  const layer = buildIncidentLayer({
    assignments: [], areas: [], hazards: [], lkp: null, userId: 'me', unitId: null, nowMs: 0,
    clues: [{ id: 'clue', lat: 29.3, lon: -94.7, label: 'Life jacket, 12:00' }, { id: 'none', lat: null, lon: null, label: 'x' }],
  })
  expect(layer.clues).toEqual([{ id: 'clue', lat: 29.3, lon: -94.7, label: 'Life jacket, 12:00' }])
})
