import { describe, expect, it } from 'vitest'
import type { Waypoint } from './types'
import { savedBy, waypointsHere } from './waypointsHere'

const w = (id: string, user_id: string, team_id: string | null, incident_id: string | null) => ({ id, user_id, team_id, incident_id }) as Waypoint
const ALL = [
  w('mine', 'me', null, null),
  w('mine, on this search', 'me', null, 'inc'),
  w('team', 'mate', 't', null),
  w('other team', 'me', 't2', 'inc'),
  // As command saves one: its own user, the search, no team.
  w('command', 'ic', null, 'inc'),
  w('command, another search', 'ic', null, 'old'),
]
const ids = (teamId: string | null, incidentId: string | null) => waypointsHere(ALL, teamId, incidentId, 'me').map((x) => x.id)

describe('the waypoints a crew sees', () => {
  it("a team's, with what command put on this search", () => expect(ids('t', 'inc')).toEqual(['team', 'command']))
  it('private: their own, with what command put on this search', () => {
    expect(ids(null, 'inc')).toEqual(['mine', 'mine, on this search', 'command'])
  })
  it("off the search, command's are gone from every list", () => {
    expect(ids('t', null)).toEqual(['team'])
    expect(ids(null, null)).toEqual(['mine', 'mine, on this search'])
  })
})

describe('who saved it', () => {
  const who = { me: 'me', incident: { current_ic_id: 'ic', created_by: 'first' }, nameOf: (id: string) => ({ mate: 'Rescue 2' })[id] ?? null }
  it('says command, a name, or that it is not known', () => {
    expect(savedBy(ALL[0], who)).toBeNull()
    expect(savedBy(ALL[4], who)).toBe('command')
    expect(savedBy(ALL[2], who)).toBe('Rescue 2')
    expect(savedBy(w('x', 'planner', null, 'inc'), who)).toBe('someone on this search')
    expect(savedBy(w('x', 'gone', 't', null), who)).toBe('a teammate')
  })
  it('a commander who opened the search and is on this team is a teammate on what the team shares', () => {
    expect(savedBy(w('x', 'mate', 't', null), { ...who, incident: { current_ic_id: 'mate', created_by: 'mate' } })).toBe('Rescue 2')
  })
})
