import { describe, expect, it } from 'vitest'
import { useAlerts } from '@/store/useAlerts'
import { collectAlerts, type AlertInput, type Known } from './alerts'
import type { FieldAssignment, FieldMessage, IncidentHazard } from './command'
import type { SosEvent } from './sos'
import type { Incident, SarRecord } from './types'

const NOW = Date.parse('2026-12-28T12:00:00Z')

const task = (over: Partial<FieldAssignment> = {}): FieldAssignment => ({
  id: 't1', incident_id: 'inc', asset_id: 'unit-1', assigned_user_id: null, created_by: 'ic',
  title: 'Box 4', instructions: 'North of the jetty.', segment_geom: null, pattern_type: 'parallel',
  track_spacing_m: 200, target_speed_kts: 6, priority: 'normal', status: 'assigned',
  created_at: '2026-12-28T11:59:00Z', updated_at: '2026-12-28T11:59:00Z',
  ...over,
})

const message = (over: Partial<FieldMessage> = {}): FieldMessage => ({
  id: 'm1', client_id: 'c1', incident_id: 'inc', sender_id: 'ic', recipient_id: null, recipient_asset_id: null,
  body: 'Shift your search half a mile north. Helo inbound 1530.', priority: 'urgent', thread_id: null,
  in_reply_to: null, delivered_at: null, read_at: null, created_at: '2026-12-28T11:59:30Z',
  ...over,
})

const incident = (over: Partial<Incident> = {}) =>
  ({
    id: 'inc', incident_number: 'INC-1', status: 'active', outcome: null, current_ic_id: 'ic',
    updated_at: '2026-12-28T11:00:00Z', ...over,
  }) as Incident

const input = (over: Partial<AlertInput> = {}): AlertInput => ({
  userId: 'me', unitId: 'unit-1', incidents: [incident()], tasks: [], messages: [], events: [], records: [], hazards: [],
  icId: 'ic', nameOf: () => null, sosAnswered: () => false, nowMs: NOW,
  ...over,
})

/** Runs the steps one after another, as the phone does, and gives back what each one told. */
function tell(...steps: Partial<AlertInput>[]): string[][] {
  let known: Known = {}
  return steps.map((s) => {
    const r = collectAlerts(input(s), known)
    known = { ...known, ...r.learned }
    return r.alerts.map((a) => `${a.title} | ${a.body}`)
  })
}

describe('hazards', () => {
  const hazard = (over: Partial<IncidentHazard> = {}): IncidentHazard => ({
    id: 'h1', incident_id: 'inc', reported_by: 'other', hazard_type: 'submerged_object', severity: 'high', label: null,
    description: 'Piling just under the surface.', lat: 29.3, lng: -94.8, radius_m: null, geom_geojson: null, active: true,
    expires_at: null, created_at: '2026-12-28T11:58:00Z', ...over,
  })

  it('tells of a new one once, and who reported it', () => {
    expect(tell({ hazards: [hazard()], nameOf: () => 'Rescue 2' }, { hazards: [hazard()] })).toEqual([
      ['Hazard: Submerged object | Severity high, reported by Rescue 2. It is on the chart. Piling just under the surface.'],
      [],
    ])
    expect(tell({ hazards: [hazard({ reported_by: 'ic', description: null, severity: 'low' })] })).toEqual([
      ['Hazard: Submerged object | Severity low, reported by command. It is on the chart.'],
    ])
  })

  it("not this crew's own, one that is over, or this morning's", () => {
    expect(
      tell({
        hazards: [
          hazard({ reported_by: 'me' }),
          hazard({ id: 'h2', active: false }),
          hazard({ id: 'h3', expires_at: '2026-12-28T11:59:00Z' }),
          hazard({ id: 'h4', created_at: '2026-12-28T05:00:00Z' }),
        ],
      }),
    ).toEqual([[]])
  })
})

describe('tasks', () => {
  it('tells of a new one once', () => {
    expect(tell({ tasks: [task()] }, { tasks: [task()] })).toEqual([['New task from command | Box 4'], []])
  })

  it('says what command changed', () => {
    const [, changed] = tell(
      { tasks: [task({ status: 'searching' })] },
      { tasks: [task({ status: 'searching', track_spacing_m: 150, instructions: 'South of the jetty.' })] },
    )
    expect(changed).toEqual(['Command has changed your task | Box 4: the spacing, the instructions.'])
    const line = '@track: {"type":"LineString","coordinates":[[-94.8,29.3],[-94.78,29.3]]}'
    expect(
      tell({ tasks: [task({ instructions: line })] }, { tasks: [task({ instructions: line.replace('29.3]]', '29.4]]') })] })[1],
    ).toEqual(['Command has changed your task | Box 4: the search area or track.'])
  })

  it('tells every crew of a task that any crew can take, and no more once somebody has it', () => {
    const open = task({ asset_id: null })
    expect(tell({ tasks: [open] }, { tasks: [open] }, { tasks: [task({ asset_id: 'unit-9' })] })).toEqual([
      ['A task for any crew | Box 4. Take it if you can do it.'], [], [],
    ])
    // Given to this crew by command, or taken with its own button.
    expect(tell({ tasks: [open] }, { tasks: [task()] })[1]).toEqual(['New task from command | Box 4'])
    expect(tell({ tasks: [open] }, { tasks: [task()], took: ['t1'] })[1]).toEqual([])
    expect(tell({ tasks: [task()] }, { tasks: [open] })[1]).toEqual(['Your task is now for any crew | Box 4. It is no longer yours.'])
  })

  it("the banner leads with this crew's own orders, not with a task anybody may take", () => {
    const urgent = (tasks: FieldAssignment[], known: Known = {}) => collectAlerts(input({ tasks }), known).alerts.map((x) => x.urgent)
    const open = task({ id: 't2', asset_id: null })
    expect(urgent([task(), open])).toEqual([true, false])
    // Losing a task is news for the crew that had it.
    expect(urgent([task({ asset_id: null })], collectAlerts(input({ tasks: [task()] }), {}).learned)).toEqual([true])
  })

  it("is quiet about this crew's own steps and other units' tasks", () => {
    expect(
      tell(
        { tasks: [task()] },
        { tasks: [task({ status: 'en_route' })] },
        { tasks: [task({ status: 'complete' })] },
        { tasks: [task({ status: 'complete' }), task({ id: 't2', asset_id: 'unit-9' })] },
      ).slice(1),
    ).toEqual([[], [], []])
    // Already under way when this phone first saw it.
    expect(tell({ tasks: [task({ status: 'searching' })] })).toEqual([[]])
  })

  it('tells of one taken back, given away, given to us, or sent again', () => {
    expect(tell({ tasks: [task()] }, { tasks: [task({ status: 'cancelled' })] })[1]).toEqual([
      'Command has taken a task back | Box 4. Do not start it.',
    ])
    expect(tell({ tasks: [task({ status: 'searching' })] }, { tasks: [task({ status: 'cancelled' })] })[1]).toEqual([
      'Command has taken a task back | Box 4. Stop, and ask command what to do next.',
    ])
    expect(tell({ tasks: [task()] }, { tasks: [task({ asset_id: 'unit-9' })] })[1]).toEqual([
      'Task given to another unit | Box 4. It is no longer yours.',
    ])
    expect(tell({ tasks: [task({ asset_id: 'unit-9' })] }, { tasks: [task()] })).toEqual([[], ['New task from command | Box 4']])
    expect(tell({ tasks: [task({ status: 'complete' })] }, { tasks: [task()] })[1]).toEqual(['New task from command | Box 4'])
  })
})

describe('messages', () => {
  it('tells of an unread one for this crew, once', () => {
    expect(tell({ messages: [message()] }, { messages: [message({ delivered_at: 'x' })] })).toEqual([
      ['Urgent message from command | Shift your search half a mile north. Helo inbound 1530.'],
      [],
    ])
  })

  it('leaves out what is read, sent by us, for others, a day old, or on the full screen already', () => {
    for (const m of [
      message({ read_at: '2026-12-28T11:59:40Z' }),
      message({ sender_id: 'me' }),
      message({ recipient_id: 'someone' }),
      message({ created_at: '2026-12-26T11:59:30Z' }),
      message({ priority: 'emergency' }),
      message({ body: 'STAND DOWN: Return to harbor.' }),
    ]) {
      expect(tell({ messages: [m] })).toEqual([[]])
    }
  })
})

describe('after an SOS', () => {
  const event = (over: Partial<SosEvent> = {}): SosEvent => ({
    id: 's1', client_id: 's1', user_id: 'other', asset_id: null, incident_id: 'inc', event_type: 'sos',
    description: 'SOS', lat: null, lng: null, extras: {}, recorded_at: '2026-12-28T11:58:00Z', ...over,
  })
  const taken = event({
    id: 'x1', client_id: 'x1', event_type: 'status_update', description: 'False alarm.', extras: { cancels_sos: 's1' },
  })
  const place = event({ id: 'p1', client_id: 'p1', lat: 29.3, lng: '-94.8', extras: { follows_sos: 's1', accuracy_m: 12 } })
  const sosAnswered = (key: string) => key === 's1'

  it('says it was a false alarm once, by report or by message, and only to who had the SOS', () => {
    const word = message({ client_id: 'sos-cancel:s1', sender_id: 'other', recipient_id: 'me', body: 'False alarm.' })
    expect(tell({ events: [event()] }, { events: [taken, event()] }, { events: [taken, event()], messages: [word] })).toEqual([
      [], ['False alarm from another crew: the SOS is off | False alarm.'], [],
    ])
    expect(tell({ events: [event()], messages: [word] }, { events: [taken, event()], messages: [word] })).toEqual([
      ['Urgent message from the search | False alarm.'], [],
    ])
    expect(tell({ events: [taken, event()] })).toEqual([[]])
    // Somebody else cannot call it off.
    expect(tell({ events: [event()] }, { events: [{ ...taken, user_id: 'third' }, event()] })[1]).toEqual([])
  })

  it('gives the position that came later to who has answered the alarm already', () => {
    expect(tell({ events: [event()] }, { events: [place, event()], sosAnswered }, { events: [place, event()], sosAnswered })).toEqual([
      [], ['SOS from another crew: there is a position now | 29.30000, -94.80000 (within 12 m). It is on the chart.'], [],
    ])
    // Still on the screen: the alarm itself shows it.
    expect(tell({ events: [event()] }, { events: [place, event()] })[1]).toEqual([])
  })
})

describe('finds', () => {
  const event = (over: Partial<SosEvent> = {}): SosEvent => ({
    id: 'e1', client_id: 'e1', user_id: 'other', asset_id: null, incident_id: 'inc', event_type: 'subject_found',
    description: 'In the water, conscious.', lat: null, lng: null, extras: null, recorded_at: '2026-12-28T11:58:00Z',
    ...over,
  })
  const clue = (over: Partial<SarRecord> = {}) =>
    ({
      id: 'r1', client_id: 'r1', user_id: 'other', incident_id: 'inc', kind: 'clue', lat: null, lon: null, note: '',
      recorded_at: '2026-12-28T11:58:00Z', payload: { clue_type: 'clothing', description: 'Orange jacket' },
      ...over,
    }) as SarRecord

  it("tells of another crew's find and clue, by name when known", () => {
    expect(tell({ events: [event()], records: [clue()], nameOf: () => 'Rescue 2' })).toEqual([
      ['Found, reported by Rescue 2 | In the water, conscious.', 'New clue from Rescue 2 | Orange jacket'],
    ])
  })

  it('leaves out our own and those of this morning', () => {
    expect(tell({ events: [event({ user_id: 'me' })], records: [clue({ user_id: 'me' })] })).toEqual([[]])
    expect(tell({ events: [event({ recorded_at: '2026-12-28T05:00:00Z' })], records: [clue({ deleted_at: 'x' })] })).toEqual([[]])
  })
})

describe('the search itself', () => {
  it('tells when it is closed by somebody else, not when this phone closed it', () => {
    const closed = { incidents: [incident({ status: 'closed', outcome: 'found_alive' } as Partial<Incident>)] }
    expect(tell({}, closed)[1]).toEqual([
      'The search is over: Closed · Found alive | INC-1. Ask command before you leave the area.',
    ])
    expect(collectAlerts(input(closed), { 'search:inc': '["active","ic"]', 'own-close:inc': '1' }).alerts).toEqual([])
    // A search that was closed before this phone knew it.
    expect(tell(closed)).toEqual([[]])
  })

  it('tells the person who is now in charge', () => {
    expect(tell({}, { incidents: [incident({ current_ic_id: 'me' })] })[1]).toEqual(['You are now in charge of this search | INC-1'])
  })
})

describe('the last known position', () => {
  const at = (lat: number) => ({ incidentId: 'inc', incidents: [incident({ lkp_lat: lat, lkp_lng: -94.8 })] })
  it('tells once when it moves, and how far', () => {
    // 0.05 degrees of latitude is 3.0 NM.
    expect(tell(at(29.5), at(29.5), at(29.55), at(29.55))).toEqual([
      [], [],
      ['The last known position has moved | 3.0 NM from where it was. Check the datum and your search pattern.'],
      [],
    ])
  })
  it('is quiet about the one this crew recorded itself, and about searches it is not on', () => {
    const own = { kind: 'lkp', user_id: 'me', lat: 29.55, lon: -94.8, id: 'r', recorded_at: '2026-12-28T11:59:00Z', created_at: '2026-12-28T11:59:00Z', payload: {} } as unknown as SarRecord
    expect(tell(at(29.5), { ...at(29.55), records: [own] })).toEqual([[], []])
    expect(tell({ ...at(29.5), incidentId: null }, { ...at(29.55), incidentId: null })).toEqual([[], []])
  })
})

describe('a phone two people share', () => {
  it('starts the second with a clean list, and keeps the first through a restart', () => {
    const news = { id: 'a', at: '', title: 't', body: '', urgent: false, section: 'incident' as const }
    const store = useAlerts.getState()
    store.setMuted(true)
    store.forUser('one')
    store.tell([news])
    store.forUser('one')
    expect(useAlerts.getState().list).toHaveLength(1)
    store.forUser('two')
    expect(useAlerts.getState().list).toEqual([])
    store.tell([news])
    expect(useAlerts.getState().list).toHaveLength(1)
  })
})
