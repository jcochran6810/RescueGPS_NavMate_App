/** The line about a similar search: where it stands, and what it leaves alone. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { html, words } from '@/test/screen'

vi.mock('zustand', async (orig) => (await import('@/test/plainStores')).plainStores(orig))
vi.mock('@/lib/supabase', async () => (await import('@/test/fakeServer')).supabaseModule())
vi.mock('@/components/NotAccepted', () => ({ NotAccepted: () => null }))

import { ME } from '@/test/fakeServer'
import { IncidentCard } from '@/components/IncidentCard'
import { StartSearch } from '@/components/StartSearch'
import { emptyStart, pickKind, setPlace, setTime, type StartDraft } from '@/lib/wizard/start'
import type { Incident } from '@/lib/types'
import { useAuth } from '@/store/useAuth'
import { useIncidents } from '@/store/useIncidents'
import { useSimilar } from '@/store/useSimilar'
import { useStartDraft } from '@/store/useStartDraft'

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const search = (id: string, over: Partial<Incident> = {}): Incident => ({
  id, client_id: id, team_id: null, incident_number: `INC-${id}`, incident_type: 'missing_person_piw', incident_name: '', urgency_level: null, status: 'active',
  lkp_lat: 29.37, lkp_lng: -94.75, lkp_time: ago(20), lkp_source: null, incident_time: null, time_last_alive: null, summary: '', created_by: ME,
  created_at: ago(4), updated_at: ago(4), more: { details: {} }, ...over,
})
const on = (cache: Incident[], current: string | null = null) => useIncidents.setState({ cache, pending: [], failed: [], currentIncidentId: current, ownerId: ME })
const starting = (d: StartDraft | null, showing = true) => useStartDraft.setState({ showing, drafts: d ? { [ME]: d } : {} })
const kind = () => pickKind(emptyStart('mine', 'p'), 'missing_vessel')
const ready = () => setTime(setPlace(kind(), { lat: 29.35, lon: -94.75 }, { way: 'typed' }), Date.now() - 600_000, false)
const LINE = 'A search for a person in the water was opened 4 min ago, 1.2 nm from yours.'

beforeEach(() => {
  useAuth.setState({ user: { id: ME }, session: null, ready: true } as never)
  useSimilar.setState({ notTheSame: {}, told: {} })
  starting(null, false)
})

describe('on the start screen', () => {
  it('is one line with two answers, under every answer and above the button, which goes on working', () => {
    on([search('a')])
    starting(ready())
    const text = words(StartSearch)
    expect(text).toMatch(new RegExp(`What kind of boat\\? Powerboat.*Not known ${LINE.replace(/\./g, '\\.')} Open that one This is another one Start search $`))
    const start = html(StartSearch).match(/<button[^>]*>(?=Start search<)/)![0]
    expect(start).not.toContain('disabled=""')
    // Nothing else is different.
    on([])
    expect(words(StartSearch)).toBe(text.replace(` ${LINE} Open that one This is another one`, ''))
  })

  it('waits for what is missing, and goes away when it is answered', () => {
    on([search('a')])
    starting(emptyStart('mine', 'p'))
    expect(words(StartSearch)).not.toContain('Open that one')
    starting(kind())
    // No place yet, opened a moment ago.
    expect(words(StartSearch)).toContain('A search for a person in the water was opened 4 min ago. Open that one')
    useSimilar.getState().answerAnother('mine', 'a')
    expect(words(StartSearch)).not.toContain('Open that one')
  })
})

describe('on the open search', () => {
  it('stands above the question, on both sides, for 5 minutes and as long as it was not answered', () => {
    const [mine, other] = [search('mine', { incident_type: 'missing_vessel', lkp_lat: 29.35, created_at: ago(1) }), search('a')]
    on([mine, other], 'mine')
    expect(words(IncidentCard)).toMatch(new RegExp(`INC-mine.*${LINE.replace(/\./g, '\\.')} Open that one This is another one.*What kind of boat\\?`))
    on([mine, other], 'a')
    expect(words(IncidentCard)).toContain('A search for a missing or overdue boat was opened 1 min ago, 1.2 nm from yours. Open that one')
    const old = [search('mine', { created_at: ago(30) }), search('a', { created_at: ago(40) })]
    on(old, 'mine')
    expect(words(IncidentCard)).not.toContain('Open that one')
    useSimilar.getState().tell('mine', ['a'])
    expect(words(IncidentCard)).toContain('was opened 40 min ago')
  })

  it('what was typed for another search can be gone on with from here', () => {
    on([search('a')], 'a')
    expect(words(IncidentCard)).not.toContain('Continue the search you started')
    starting(ready(), false)
    expect(words(IncidentCard)).toContain('Continue the search you started')
  })
})
