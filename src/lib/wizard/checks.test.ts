import { describe, expect, it, vi } from 'vitest'
import { words } from '@/test/screen'
import { initialAnswers } from './answers'
import { futureTimes } from './checks'

vi.mock('@/lib/supabase', () => ({ supabase: {} }))
const { FutureNotice } = await import('@/components/IncidentWizard')

/** Half past midnight on 5 March 2026, on this phone's clock. */
const NIGHT = new Date(2026, 2, 5, 0, 30).getTime()
const base = {
  ...initialAnswers(),
  incidentType: 'missing_person_piw',
  incidentDate: '2026-03-05', lastSeenDate: '2026-03-05', reportedDate: '2026-03-05',
}

describe('times that have not come yet', () => {
  it('23:45 typed at 00:30 was last night', () => {
    const got = futureTimes({ ...base, lastSeenTimeHour: '23', lastSeenTimeMinute: '45' }, NIGHT)
    expect(got).toEqual([
      { step: 'times', key: 'lastSeenTime', label: 'Last seen / last contact', fix: { lastSeenDate: '2026-03-04' }, day: 'yesterday' },
    ])
    // Pressing the button puts it right.
    expect(futureTimes({ ...base, lastSeenTimeHour: '23', lastSeenTimeMinute: '45', ...got[0].fix }, NIGHT)).toEqual([])
  })

  it('knows the day before the first of a month', () => {
    const got = futureTimes({ ...base, incidentDate: '2026-03-01', incidentTimeHour: '23', incidentTimeMinute: '45' }, new Date(2026, 2, 1, 0, 30).getTime())
    expect(got.map((g) => g.fix)).toEqual([{ incidentDate: '2026-02-28' }])
  })

  it('a wrong date with a time that has been today is today', () => {
    const got = futureTimes({ ...base, incidentDate: '2026-03-06', incidentTimeHour: '0', incidentTimeMinute: '10' }, NIGHT)
    expect(got.map((g) => [g.day, g.fix])).toEqual([['today', { incidentDate: '2026-03-05' }]])
  })

  it('five minutes ahead is the clock, six is not; a time with a box empty is not a time', () => {
    const at = (h: string, m: string) => futureTimes({ ...base, incidentTimeHour: h, incidentTimeMinute: m }, NIGHT).length
    expect([at('0', '35'), at('0', '36'), at('0', '10'), at('23', '')]).toEqual([0, 1, 0, 0])
  })

  it('a departure must have been; an expected arrival may be ahead', () => {
    const trip = { ...base, incidentType: 'missing_vessel', departureTime: '2026-03-05T08:00', expectedArrivalTime: '2026-03-05T18:00' }
    expect(futureTimes(trip, NIGHT).map((g) => [g.key, g.fix])).toEqual([['departureTime', { departureTime: '2026-03-04T08:00' }]])
  })

  it('says so on the page, with the way out', () => {
    const times = futureTimes({ ...base, lastSeenTimeHour: '23', lastSeenTimeMinute: '45' }, NIGHT)
    const page = words(FutureNotice, { times, onFix: () => {} })
    expect(page).toContain('Last seen / last contact: that time is in the future. Did you mean yesterday?')
    expect(page).toContain('Yes, yesterday')
    expect(words(FutureNotice, { times: [], onFix: () => {} })).toBe('')
  })
})
