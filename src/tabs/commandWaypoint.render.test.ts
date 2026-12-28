import { beforeEach, expect, it, vi } from 'vitest'
import { words } from '@/test/screen'

vi.mock('zustand', async (orig) => (await import('@/test/plainStores')).plainStores(orig))
vi.mock('@/lib/supabase', async () => (await import('@/test/fakeServer')).supabaseModule())

import { ME } from '@/test/fakeServer'
import { NearbyWaypoints } from '@/components/NearbyWaypoints'
import type { Incident, Waypoint } from '@/lib/types'
import { useAuth } from '@/store/useAuth'
import { useIncidents } from '@/store/useIncidents'
import { useTeams } from '@/store/useTeams'
import { useWaypoints } from '@/store/useWaypoints'
import { EtaTab } from './EtaTab'
import { WaypointsTab } from './WaypointsTab'

const now = new Date().toISOString()
/** As command saves one for every crew (services/orders.js there): on the search, under no team. */
const point: Waypoint = {
  id: 'w', user_id: 'ic', team_id: null, incident_id: 'inc', name: 'Check this dock', lat: 29.5, lon: -94.8, note: '', photos: [], created_at: now, updated_at: now,
}

beforeEach(() => {
  useAuth.setState({ user: { id: ME }, session: null, ready: true } as never)
  useTeams.setState({ teams: [{ id: 't', name: 'Crew' }], members: [], activeTeamId: 't' } as never)
  useIncidents.setState({
    cache: [{ id: 'inc', client_id: 'inc', team_id: 't', incident_number: 'INC-1', status: 'active', current_ic_id: 'ic', created_by: 'ic', created_at: now, updated_at: now } as Incident],
    pending: [], failed: [], currentIncidentId: 'inc', ownerId: ME,
  })
  useWaypoints.setState({ cache: [point], pending: [], failed: [] })
})

it('a waypoint command puts on the search is in every list of a crew that works with a team', () => {
  expect(words(WaypointsTab)).toMatch(/Check this dock.*Saved by command/)
  for (const screen of [NearbyWaypoints, EtaTab]) expect(words(screen as never)).toContain('Check this dock')
})
