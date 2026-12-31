import { beforeEach, describe, expect, it, vi } from 'vitest'
import { html, words } from '@/test/screen'

vi.mock('zustand', async (orig) => (await import('@/test/plainStores')).plainStores(orig))
vi.mock('@/lib/supabase', async () => (await import('@/test/fakeServer')).supabaseModule())
// The hook behind this one needs a browser, and nothing here was refused.
vi.mock('@/components/NotAccepted', () => ({ NotAccepted: () => null }))

import { ME } from '@/test/fakeServer'
import { CloseIncident } from '@/components/CloseIncident'
import { IncidentCard } from '@/components/IncidentCard'
import { VictimCard } from '@/components/VictimCard'
import type { Incident } from '@/lib/types'
import { useAuth } from '@/store/useAuth'
import { useIncidents } from '@/store/useIncidents'
import { useVictims, formKey } from '@/store/useVictims'
import { victimRow, EMPTY_VICTIM } from '@/lib/victim'

const incident = (over: Partial<Incident> = {}): Incident => ({
  id: 'inc', client_id: 'inc', team_id: null, incident_number: 'INC-1', incident_type: 'missing_person_piw',
  incident_name: '', urgency_level: 'high', status: 'active', lkp_lat: null, lkp_lng: null, lkp_time: null,
  lkp_source: null, incident_time: null, time_last_alive: null, summary: '', created_by: ME,
  created_at: new Date(Date.now() - 3_600_000).toISOString(), updated_at: new Date().toISOString(), ...over,
})
const on = (i: Incident) => useIncidents.setState({ cache: [i], pending: [], failed: [], currentIncidentId: i.id, ownerId: ME })

beforeEach(() => {
  useAuth.setState({ user: { id: ME }, session: null, ready: true } as never)
  useVictims.setState({ people: {}, pending: [], failed: [], typed: {} })
})

describe('ending a search', () => {
  it('starts on no answer, and cannot be sent like that', () => {
    const form = html(CloseIncident, { incident: incident(), onDone: () => {} })
    expect(form).toMatch(/<option value="" selected="">How did it end\?/)
    expect(form).toMatch(/<button[^>]*disabled=""[^>]*>Close<\/button>/)
  })

  it('the button that only saves a file does not say it tells command', () => {
    on(incident())
    expect(words(IncidentCard)).toContain('Save handoff file')
    expect(words(IncidentCard)).not.toContain('Handoff to command')
  })
})

describe('a search command has suspended', () => {
  it('is said in words, with what to do, not only as a badge', () => {
    on(incident({ status: 'suspended' }))
    expect(words(IncidentCard)).toMatch(/This search is suspended Command has stopped it for now\. Ask command by radio what to do next\./)
    on(incident())
    expect(words(IncidentCard)).not.toContain('suspended')
  })
})

describe('a description that was typed and not saved', () => {
  it('is said on the card, for a new person and for one on the list', () => {
    useVictims.setState({
      people: { inc: [{ ...victimRow({ ...EMPTY_VICTIM, name: 'Ana' }, 'inc'), id: 'p1', incident_id: 'inc', created_at: '2026-08-01T10:00:00Z' }] },
    })
    expect(words(VictimCard, { incidentId: 'inc' })).not.toContain('not saved')
    useVictims.getState().keepTyped(formKey('inc', 'p1'), { hair_color: 'grey, long' })
    expect(words(VictimCard, { incidentId: 'inc' })).toContain('Changes typed here are not saved yet')
    useVictims.getState().keepTyped(formKey('inc', 'p1'), {})
    useVictims.getState().keepTyped(formKey('inc', null), { hair_color: 'grey, long' })
    expect(words(VictimCard, { incidentId: 'inc' })).toMatch(/not saved yet\. Nobody else can see it\. Go on with the description/)
  })

  it('says what changes the survival time, and does not promise that swimming does', () => {
    const text = words(VictimCard, { incidentId: 'inc' })
    expect(text).toContain('counts the life jacket, clothing, age and build, here as at command')
    expect(text).not.toContain('swimming ability')
  })
})
