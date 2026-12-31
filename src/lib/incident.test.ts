import { describe, it, expect } from 'vitest'
import {
  newIncidentNumber,
  incidentHandoff,
  INCIDENT_TYPES,
  CLOSE_OPTIONS,
  closeQuestion,
  leaveQuestion,
  incidentTypeLabel,
  recordsForSearch,
  canonicalIncidentType,
  closePatch,
  normalizeIncident,
  incidentStatusLabel,
  isFieldCreated,
  incidentScopeFilter,
  canUpdateIncident,
  lkpNoteForCommand,
} from './incident'
import type { Incident, SarRecord } from './types'

const INCIDENT: Incident = {
  id: 'a0000000-0000-4000-8000-000000000001',
  client_id: 'a0000000-0000-4000-8000-000000000001',
  team_id: null,
  incident_number: 'INC-260806-ABCDE',
  incident_type: 'piw',
  incident_name: 'Test PIW',
  urgency_level: 'high',
  status: 'active',
  lkp_lat: 29.5,
  lkp_lng: -94.8,
  lkp_time: '2026-08-06T12:00:00.000Z',
  lkp_source: 'field_gps',
  incident_time: '2026-08-06T12:00:00.000Z',
  time_last_alive: null,
  summary: '',
  created_by: 'u1',
  created_at: '2026-08-06T12:05:00.000Z',
  updated_at: '2026-08-06T12:05:00.000Z',
}

function record(over: Partial<SarRecord>): SarRecord {
  return {
    id: crypto.randomUUID(),
    client_id: crypto.randomUUID(),
    user_id: 'u1',
    team_id: null,
    incident_id: INCIDENT.id,
    kind: 'clue',
    lat: null,
    lon: null,
    recorded_at: '2026-08-06T13:00:00.000Z',
    payload: { clue_type: 'debris' },
    note: '',
    created_at: '2026-08-06T13:00:00.000Z',
    updated_at: '2026-08-06T13:00:00.000Z',
    ...over,
  }
}

describe('newIncidentNumber', () => {
  it('is the RescueGPS field format with a five-character tail', () => {
    const n = newIncidentNumber(new Date('2026-08-06T12:00:00Z'))
    expect(n).toMatch(/^INC-\d{6}-[2-9A-HJKMNP-Z]{5}$/)
  })

  it('is deterministic from the incident uuid, so retries agree', () => {
    const d = new Date('2026-08-06T12:00:00Z')
    const seed = 'a0000000-0000-4000-8000-000000000001'
    expect(newIncidentNumber(d, seed)).toBe(newIncidentNumber(d, seed))
  })
})

describe('incidentHandoff', () => {
  it('emits the RescueGPS table shapes: lng not lon, their exact columns', () => {
    const records: SarRecord[] = [
      record({
        kind: 'lkp',
        lat: 29.5,
        lon: -94.8,
        recorded_at: '2026-08-06T12:00:00.000Z',
        payload: { source: 'gps', object_type: 'person_in_water', position_error_nm: 0.1 },
      }),
      record({
        kind: 'drift_marker',
        lat: 29.5,
        lon: -94.8,
        payload: {
          marker_type: 'orange',
          deploy: { lat: 29.5, lon: -94.8, time: '2026-08-06T12:10:00.000Z' },
          retrieve: { lat: 29.51, lon: -94.79, time: '2026-08-06T13:10:00.000Z' },
          set_deg: 41,
          drift_kts: 1.2,
          distance_nm: 1.2,
          hours: 1,
        },
      }),
      record({ kind: 'clue', lat: 29.52, lon: -94.78, note: 'life jacket' }),
      record({
        kind: 'environment',
        payload: {
          wind_from_deg: 180,
          wind_kts: 12,
          current_toward_deg: 45,
          current_kts: 1.5,
          water_temp_c: 21,
        },
      }),
    ]
    const out = JSON.parse(incidentHandoff({ incident: INCIDENT, records }))

    expect(out.format).toBe('rescuegps-navmate/incident-handoff')
    expect(out.incident).toMatchObject({
      incident_number: 'INC-260806-ABCDE',
      // The fixture carries the legacy code; the handoff speaks C1.
      incident_type: 'missing_person_piw',
      lkp_lat: 29.5,
      lkp_lng: -94.8,
      lkp_source: 'field_gps',
    })
    expect(out.incident).not.toHaveProperty('lkp_lon')

    // lkp_history rows in their column names.
    expect(out.lkp_history).toHaveLength(1)
    expect(out.lkp_history[0]).toMatchObject({ lat: 29.5, lng: -94.8, source: 'gps' })

    // field_drift_data: the measured drift card, km + knots as they store it.
    expect(out.field_drift_data).toHaveLength(1)
    expect(out.field_drift_data[0]).toMatchObject({
      marker_type: 'orange',
      deploy_lat: 29.5,
      deploy_lng: -94.8,
      retrieve_lat: 29.51,
      bearing: 41,
      speed_knots: 1.2,
    })
    expect(out.field_drift_data[0].distance_km).toBeCloseTo(1.2 * 1.852, 3)

    // Clues as field_events.
    expect(out.field_events[0]).toMatchObject({
      event_type: 'clue_found',
      severity: 'info',
      description: 'debris: life jacket',
      lat: 29.52,
      lng: -94.78,
    })

    // The drift engine parameter object, canonical leeway_type.
    expect(out.simulate_drift_params).toMatchObject({
      lat: 29.5,
      lng: -94.8,
      wind_speed_kts: 12,
      wind_direction_deg: 180,
      current_speed_kts: 1.5,
      current_direction_deg: 45,
      leeway_type: 'person_in_water',
    })
  })

  it('ignores records from other incidents and unretrieved markers', () => {
    const records: SarRecord[] = [
      record({ incident_id: 'other' }),
      record({
        kind: 'drift_marker',
        payload: {
          marker_type: 'dye',
          deploy: { lat: 29.5, lon: -94.8, time: '2026-08-06T12:10:00.000Z' },
        },
      }),
    ]
    const out = JSON.parse(incidentHandoff({ incident: INCIDENT, records }))
    expect(out.field_events).toHaveLength(0)
    expect(out.field_drift_data).toHaveLength(0)
  })

  it('sends where a marker was picked up, and no drift nobody can believe', () => {
    // 18.6 km north in half an hour is 20.1 knots: a jumped position.
    const records = [
      record({
        kind: 'drift_marker',
        payload: {
          marker_type: 'orange',
          deploy: { lat: 29.5, lon: -94.8, time: '2026-08-06T12:00:00.000Z', accuracy_m: 5 },
          retrieve: { lat: 29.6674, lon: -94.8, time: '2026-08-06T12:30:00.000Z', accuracy_m: 5 },
          set_deg: 0, drift_kts: 20.1, distance_nm: 10.04, hours: 0.5,
        },
      }),
    ]
    const [row] = JSON.parse(incidentHandoff({ incident: INCIDENT, records })).field_drift_data
    expect(row).toMatchObject({ retrieve_lat: 29.6674, bearing: null, speed_knots: null, distance_km: null })
  })

  it('names the conditions nobody recorded, for the drift engine', () => {
    const lkp = record({
      kind: 'lkp', lat: 29.5, lon: -94.8,
      payload: { source: 'gps', object_type: 'person_in_water', position_error_nm: 0.1 },
    })
    const params = (payload?: SarRecord['payload']) =>
      JSON.parse(
        incidentHandoff({ incident: INCIDENT, records: payload ? [lkp, record({ kind: 'environment', payload })] : [lkp] }),
      ).simulate_drift_params
    expect(params()).toMatchObject({ wind_speed_kts: null, current_speed_kts: null, missing: ['wind', 'current'] })
    expect(params({ wind_from_deg: 180, wind_kts: 12 }).missing).toEqual(['current'])
    // Measured off a marker the wind pushed too: left out on purpose.
    expect(params({ wind_from_deg: 180, wind_kts: 12, current_toward_deg: 45, current_kts: 1, current_includes_wind: true })).toMatchObject({
      wind_speed_kts: null,
      wind_in_current: true,
      missing: [],
    })
  })

  it('maps an old-key object type to its canonical code', () => {
    const records: SarRecord[] = [
      record({
        kind: 'lkp',
        lat: 29.5,
        lon: -94.8,
        payload: { source: 'witness', object_type: 'kayak', position_error_nm: 1 },
      }),
    ]
    const out = JSON.parse(incidentHandoff({ incident: INCIDENT, records }))
    expect(out.simulate_drift_params.leeway_type).toBe('kayak_sea')
  })
})

describe('the answers about a search', () => {
  const entry = {
    id: 'e1', incident_id: INCIDENT.id, event_type: 'note_added', description: 'Life jacket on: Yes. Said by the brother.', recorded_by: 'me', created_at: '2026-08-06T12:20:00.000Z',
    details: { kind: 'answer', v: 1, key: 'hasLifeJacket', personId: 'p1', state: 'known', value: true, saidBy: 'the brother' },
  }

  it('go along in the handoff: the boat, the details, and who said what when', () => {
    const out = JSON.parse(incidentHandoff({
      incident: { ...INCIDENT, incident_type: 'missing_vessel', urgency_level: null, more: { vessel_name: 'Sea Test', details: { peopleCount: '3', positionRadiusNm: 2 } } },
      records: [], entries: [entry],
    }))
    expect(out.incident).toMatchObject({ vessel_name: 'Sea Test', urgency_level: null, details: { peopleCount: '3', positionRadiusNm: 2 } })
    expect(out.timeline_events).toEqual([{ event_type: 'note_added', description: entry.description, details: entry.details, created_at: entry.created_at }])
  })

  it('a handoff without them is as it was', () => {
    const out = JSON.parse(incidentHandoff({ incident: INCIDENT, records: [] }))
    expect(out.timeline_events).toEqual([])
    expect(out.incident).not.toHaveProperty('details')
  })
})

describe('choice lists', () => {
  it('every kind of search the start screen offers has its own words', () => {
    expect(['missing_vessel', 'found_watercraft', 'debris_found', 'other'].map(incidentTypeLabel)).toEqual(['Boat missing or overdue', 'Empty boat found', 'Debris or gear found', 'Something else'])
  })

  it('incident types are all valid against the RescueGPS CHECK constraint', () => {
    const allowed = new Set([
      'piw', 'kayak', 'jetski', 'swimmer', 'diver', 'missing_vessel',
      'capsized_vessel', 'debris_field', 'life_raft', 'found_watercraft',
      'vessel_overdue', 'vessel_in_distress', 'missing_person', 'medical',
      'fire', 'hazmat', 'other', 'missing_person_piw', 'debris_found',
      'medical_emergency', 'missing_person_land', 'mass_rescue',
      // Added by 20260914000000, applied to ekhvfypxuxskjglwwoqh. This list is
      // a copy of a live CHECK on a table shared with the command system, so
      // it is the guard that stops a picker offering a code the database will
      // refuse — and a refused write stops the whole offline queue behind it.
      'jumper',
    ])
    for (const t of INCIDENT_TYPES) expect(allowed.has(t.value)).toBe(true)
    // A retired code must still render as words: it is in rows already written
    // here and in the command system's, and a closed search should not show
    // `jetski` on screen because the picker moved on.
    expect(incidentTypeLabel('jetski')).toBe('Jet ski missing / overdue')
    expect(INCIDENT_TYPES.some((t) => t.value === 'jetski')).toBe(false)
    expect(incidentTypeLabel('jumper')).toBe('Jumper / long fall')
    for (const s of CLOSE_OPTIONS) {
      expect([
        'found_alive', 'found_deceased', 'not_found', 'false_alarm', 'cancelled',
      ]).toContain(s.value)
    }
  })

  it('writes missing_person_piw and never piw, but still reads piw', () => {
    expect(INCIDENT_TYPES.some((t) => t.value === 'piw')).toBe(false)
    expect(INCIDENT_TYPES.some((t) => t.value === 'missing_person_piw')).toBe(true)
    expect(canonicalIncidentType('piw')).toBe('missing_person_piw')
    expect(incidentTypeLabel('piw')).toBe('Person in water')
    expect(incidentTypeLabel('missing_person_piw')).toBe('Person in water')
  })
})

describe('questions before something that cannot be taken back', () => {
  it('closing names the search, the result and who it stops', () => {
    expect(closeQuestion('INC-1', 'found_alive')).toBe(
      'Close INC-1 as "Found alive"? Command and every crew on it see this, and the search stops for all of them. Only command can open it again.',
    )
    expect(closeQuestion('INC-1', 'not_found')).toContain('as "Not found, search ended"?')
  })

  it('leaving is always asked, with what is not sent yet when there is any', () => {
    expect(leaveQuestion('INC-1', null)).toMatch(/^Leave INC-1\? Command no longer sees where you are/)
    expect(leaveQuestion('INC-1', null)).not.toContain('Not sent yet')
    expect(leaveQuestion('INC-1', '2 clues')).toContain('Not sent yet: 2 clues.')
  })
})

describe('status vs outcome (contract C2)', () => {
  it('closing with an outcome writes status closed, the outcome and the time', () => {
    const now = new Date('2026-09-24T10:00:00.000Z')
    expect(closePatch('found_alive', now)).toEqual({
      status: 'closed',
      outcome: 'found_alive',
      outcome_time: '2026-09-24T10:00:00.000Z',
      ended_at: '2026-09-24T10:00:00.000Z',
    })
  })

  it('cancelling is a lifecycle status with no outcome', () => {
    expect(closePatch('cancelled')).toEqual({ status: 'cancelled' })
  })

  it('reads legacy rows in the contract vocabulary', () => {
    const legacy = normalizeIncident({ ...INCIDENT, status: 'not_found' })
    expect(legacy.status).toBe('closed')
    expect(legacy.outcome).toBe('not_found')
    expect(legacy.incident_type).toBe('missing_person_piw')
    expect(normalizeIncident({ ...INCIDENT, status: 'completed' }).status).toBe('closed')
    // Already canonical: returned as-is.
    const fresh = { ...INCIDENT, incident_type: 'kayak' }
    expect(normalizeIncident(fresh)).toBe(fresh)
  })

  it('labels a closed incident with its outcome', () => {
    expect(incidentStatusLabel({ status: 'closed', outcome: 'found_alive' })).toBe(
      'Closed · Found alive',
    )
    expect(incidentStatusLabel({ status: 'found_deceased' })).toBe(
      'Closed · Found deceased',
    )
    // A word this version does not know is left out, never shown as "undefined".
    expect(incidentStatusLabel({ status: 'closed', outcome: 'something_new' as never })).toBe('Closed')
    expect(incidentStatusLabel({ status: 'closed', outcome: null })).toBe('Closed')
    expect(incidentStatusLabel({ status: 'cancelled', outcome: null })).toBe('Cancelled')
    expect(incidentStatusLabel({ status: 'active' })).toBe('Active')
  })
})

describe('recordsForSearch', () => {
  const rec = (team: string | null, incident: string | null, id: string) => ({
    id,
    team_id: team,
    incident_id: incident,
  })

  it('keeps the team scope every other list uses', () => {
    const all = [rec('t1', null, 'a'), rec(null, null, 'b'), rec('t2', null, 'c')]
    expect(recordsForSearch(all, 't1', null).map((r) => r.id)).toEqual(['a'])
    expect(recordsForSearch(all, null, null).map((r) => r.id)).toEqual(['b'])
  })

  /*
   * The bug this function exists for: a second search picking up the first
   * one's LKP, conditions and drift markers — and the timers that run off
   * them — because they were in the same team scope.
   */
  it('does not let a new incident inherit the last one’s records', () => {
    const all = [
      rec('t1', 'inc2', 'new'),
      rec('t1', 'inc1', 'old'),
      rec('t1', null, 'untagged'),
    ]
    expect(recordsForSearch(all, 't1', 'inc2').map((r) => r.id)).toEqual(['new'])
  })

  it('shows untagged records only while no incident is open', () => {
    const all = [rec('t1', 'inc1', 'tagged'), rec('t1', null, 'untagged')]
    // Stamped before anything was opened — the order this app is built around.
    expect(recordsForSearch(all, 't1', null).map((r) => r.id)).toEqual(['untagged'])
  })

  it('leaves the worksheet empty once the search is closed', () => {
    const all = [rec('t1', 'inc1', 'a'), rec('t1', 'inc1', 'b')]
    expect(recordsForSearch(all, 't1', null)).toEqual([])
  })
})

describe('whose incident is it', () => {
  it('tells a field incident from one the command wizard opened', () => {
    // NavMate: client_id is the incident's own id.
    expect(isFieldCreated(INCIDENT)).toBe(true)
    // A team incident is NavMate's whatever its client_id says.
    expect(isFieldCreated({ ...INCIDENT, client_id: null, team_id: 'b0000000-0000-4000-8000-000000000002' })).toBe(true)
    // The command wizard since 2026-09-30: a random save key, never the id.
    // Taken from a live row (INC-261001-TR3GE).
    expect(
      isFieldCreated({
        id: '66048119-04ad-4be2-863b-e3ff01e3739c',
        client_id: 'a21582a3-0195-4afd-b195-fc85838a3f4d',
        team_id: null,
      }),
    ).toBe(false)
    // And before it: no client_id at all.
    expect(isFieldCreated({ ...INCIDENT, client_id: null })).toBe(false)
  })

  it('asks for the crew\'s own incidents and their teams\', and nothing spliced in', () => {
    const uid = 'c0000000-0000-4000-8000-000000000003'
    const team = 'b0000000-0000-4000-8000-000000000002'
    expect(incidentScopeFilter(uid, [])).toBe(`created_by.eq.${uid}`)
    expect(incidentScopeFilter(uid, [team])).toBe(`created_by.eq.${uid},team_id.in.(${team})`)
    // Anything that is not a UUID never reaches the query string.
    expect(incidentScopeFilter(uid, [team, 'x),created_by.neq.(y'])).toBe(
      `created_by.eq.${uid},team_id.in.(${team})`,
    )
    expect(() => incidentScopeFilter('nobody', [team])).toThrow()
  })
})

describe('canUpdateIncident — whose write the incident row takes', () => {
  const TEAM = 'b0000000-0000-4000-8000-000000000002'
  it('the creator, the current IC, and the team on its own search', () => {
    expect(canUpdateIncident({ created_by: 'u1', team_id: null, current_ic_id: null }, 'u1', null)).toBe(true)
    expect(canUpdateIncident({ created_by: 'cmd', team_id: null, current_ic_id: 'u1' }, 'u1', null)).toBe(true)
    expect(canUpdateIncident({ created_by: 'mate', team_id: TEAM, current_ic_id: 'mate' }, 'u1', TEAM)).toBe(true)
  })

  it('not a crew on a search they joined — RLS would refuse it as "0 rows", which looks like success', () => {
    expect(canUpdateIncident({ created_by: 'cmd', team_id: null, current_ic_id: 'cmd' }, 'u1', TEAM)).toBe(false)
    expect(canUpdateIncident({ created_by: 'other', team_id: 'another-team', current_ic_id: 'other' }, 'u1', TEAM)).toBe(false)
    expect(canUpdateIncident({ created_by: 'u1', team_id: null, current_ic_id: null }, null, null)).toBe(false)
  })
})

describe('the last known position on a search command runs', () => {
  const payload = { source: 'witness', object_type: 'person_in_water', position_error_nm: 1 } as const
  it('carries the times this crew may not write on the incident, in UTC', () => {
    expect(
      lkpNoteForCommand('Seen from the pier', {
        ...payload,
        time_in_water: '2026-08-01T18:05:00.000Z',
        last_seen_alive: '2026-08-01T18:20:00.000Z',
      }),
    ).toBe('In the water since 2026-08-01 18:05 UTC. Last seen alive 2026-08-01 18:20 UTC. Seen from the pier')
  })
  it('adds nothing nobody has said', () => {
    expect(lkpNoteForCommand('', { ...payload, time_in_water: null, last_seen_alive: null })).toBe('')
    expect(lkpNoteForCommand('Seen from the pier', payload)).toBe('Seen from the pier')
  })
})
