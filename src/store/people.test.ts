import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase', async () => (await import('@/test/fakeServer')).supabaseModule())

import { ME, server, type Asked } from '@/test/fakeServer'
import { draftOf, EMPTY_VICTIM, foundOf, foundPatch, leastTime, typedOn, victimChanges, victimRow, victimSummary, type VictimRow } from '@/lib/victim'
import { incidentHandoff } from '@/lib/incident'
import { useAuth } from './useAuth'
import { formKey, peopleOf, takeOldWizardQueue, useVictims } from './useVictims'

/**
 * Everybody being looked for is on the phone, not only the first person
 * entered. The server here keeps its own table; what the store claims is
 * checked against that table, never against the store.
 */
const INC = 'inc'
let table: VictimRow[] = []
const row = (id: string, name: string, over: object = {}): VictimRow =>
  ({ ...victimRow({ ...EMPTY_VICTIM, name }, INC), id, incident_id: INC, created_at: `2026-08-01T10:00:0${id.slice(-1)}Z`, ...over })

const idIn = (a: Asked) => /[?&]id=eq\.([^&]*)/.exec(a.query)?.[1]
function database(a: Asked) {
  if (a.table !== 'victims') return undefined
  if (a.method === 'GET') {
    if (/limit=1\b/.test(a.query)) return { status: 200, body: table.slice(0, 1) }
    return { status: 200, body: table }
  }
  if (a.method === 'PATCH') {
    const hit = table.filter((r) => r.id === idIn(a))
    table = table.map((r) => (r.id === idIn(a) ? { ...r, ...(a.body as object) } : r))
    return { status: 200, body: hit.map((r) => ({ id: r.id })) }
  }
  const r = a.body as VictimRow
  if (!table.some((x) => x.id === r.id)) table = [...table, r]
  return { status: 201 }
}

const people = () => peopleOf(useVictims.getState(), INC)
const names = () => people().map((p) => p.name)
const load = () => useVictims.getState().load(INC)
const signal = (onLine: boolean) => vi.stubGlobal('navigator', { onLine })

beforeEach(() => {
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  signal(true)
  server.reset()
  server.answer = database
  table = []
  localStorage.clear()
  useAuth.setState({ user: { id: ME } as never })
  useVictims.getState().clearLocal()
  useVictims.setState({ syncing: false, ownerId: ME })
})

describe('several people on one search', () => {
  it('every one command has is read, in the order entered', async () => {
    table = [row('1', 'Ana'), row('2', 'Ben'), row('3', 'Cho')]
    await load()
    expect(names()).toEqual(['Ana', 'Ben', 'Cho'])
  })

  it('never reads the whole row: that table holds medical detail', async () => {
    await load()
    const { query } = server.asked.find((a) => a.table === 'victims')!
    expect(query).toContain('select=id')
    expect(query).not.toMatch(/select=\*/)
  })

  it('an estimated age and a child size are said with the age and the size, and the medical list stays on the server', async () => {
    const list = ['cardiac_history', 'about: seen off the pier', 'age is an estimate', 'body size: child']
    table = [row('1', 'Ana', { age: 9, medical_conditions: list }), row('2', 'Ben', { age: 40, medical_conditions: ['cardiac_history'] })]
    const answers = (a: Asked) => {
      const asked = /medical_conditions=cs\.\{([^}]*)\}/.exec(a.query)?.[1].replace(/\+/g, ' ')
      if (!asked) {
        // The database sends the columns asked for and no others.
        const cols = /select=([^&]*)/.exec(a.query)?.[1].split(',')
        const answer = database(a)
        return cols && Array.isArray(answer?.body)
          ? { ...answer, body: (answer.body as VictimRow[]).map((r) => Object.fromEntries(cols.map((c) => [c, r[c]]))) }
          : answer
      }
      return { status: 200, body: table.filter((r) => (r.medical_conditions as string[]).includes(asked)).map((r) => ({ id: r.id })) }
    }
    server.answer = answers
    await load()
    const said = () => people().map((p) => victimSummary(draftOf(p), p))
    expect(said()[0]).toMatch(/^Ana · about 9 · child size · /)
    expect(said()[1]).toMatch(/^Ben · 40 · /)
    expect(JSON.stringify(localStorage.getItem('navmate.victims.v1'))).not.toMatch(/cardiac|pier/)
    // Those two questions unanswered: what the phone knew stays.
    server.answer = (a) => (/medical_conditions=cs/.test(a.query) ? { status: 500, body: '' } : answers(a))
    await load()
    expect(said()[0]).toContain('child size')
  })

  it('a correction goes to the person it is about, and carries only what was changed', async () => {
    table = [row('1', 'Ana'), row('2', 'Ben', { upper_clothing_color: 'red', has_life_jacket: true })]
    await load()
    const ben = people()[1]
    const was = draftOf(ben)
    await useVictims.getState().edit(ben, victimChanges(was, { ...was, upper_clothing_color: '', has_life_jacket: false }))
    expect(server.sent('victims', 'PATCH')).toEqual([{ upper_clothing_color: null, has_life_jacket: false }])
    expect(table[0].name).toBe('Ana')
    expect(table[1]).toMatchObject({ name: 'Ben', upper_clothing_color: null, has_life_jacket: false })
    expect(people()[1]).toMatchObject({ upper_clothing_color: null, has_life_jacket: false })
  })

  it('somebody added out of signal shows at once and is sent once', async () => {
    table = [row('1', 'Ana')]
    await load()
    signal(false)
    expect(await useVictims.getState().add(INC, [victimRow({ ...EMPTY_VICTIM, name: 'Ben' }, INC)])).toBe(true)
    expect(names()).toEqual(['Ana', 'Ben'])
    const ben = people()[1]
    await useVictims.getState().edit(ben, { injuries: 'cut hand' })
    signal(true)
    await load()
    await load()
    expect(table.map((r) => [r.name, r.injuries])).toEqual([['Ana', null], ['Ben', 'cut hand']])
    expect(names()).toEqual(['Ana', 'Ben'])
  })

  it('found works for any of them, with when and where, and waits when there is no signal', async () => {
    table = [row('1', 'Ana'), row('2', 'Ben'), row('3', 'Cho')]
    await load()
    signal(false)
    await useVictims.getState().edit(people()[1], foundPatch('rescued', { at: '2026-08-01T12:00:00.000Z', position: { lat: 29.3, lon: -94.7 } }))
    // Out of the water on this phone at once: the clock runs for the others.
    expect(leastTime(people())).toMatchObject({ who: '2 of 3 people' })
    expect(table[1].status).toBe('missing')
    signal(true)
    await load()
    expect(server.sent('victims', 'PATCH')).toEqual([
      { status: 'rescued', located_at: '2026-08-01T12:00:00.000Z', located_lat: 29.3, located_lng: -94.7 },
    ])
    expect(table.map((r) => r.status)).toEqual(['missing', 'rescued', 'missing'])
    expect(foundOf(people()[1])).toEqual({ at: '2026-08-01T12:00:00.000Z', position: { lat: 29.3, lon: -94.7 } })
    // The next phone reads it too.
    expect(server.asked.some((a) => a.method === 'GET' && /select=[^&]*located_at,located_lat,located_lng/.test(a.query))).toBe(true)
  })

  it('a correction the server does not make is said, not lost', async () => {
    table = [row('1', 'Ana')]
    await load()
    const ana = people()[0]
    table = []
    await useVictims.getState().edit(ana, { injuries: 'none' })
    expect(useVictims.getState().failed).toMatchObject([{ reason: expect.stringContaining('not on this search any more') }])
  })
})

describe('entered before this phone had seen who is on the list', () => {
  const enter = async (name: string, over: object = {}) => {
    signal(false)
    await useVictims.getState().add(INC, [victimRow({ ...EMPTY_VICTIM, name, ...over }, INC)])
    signal(true)
  }

  it('the same person command already has is corrected, not added twice', async () => {
    table = [row('1', 'Ana', { hair_color: 'black' }), row('2', 'Ben')]
    await enter(' ben ', { injuries: 'cut hand' })
    const local = people()[0]
    await load()
    expect(table).toHaveLength(2)
    expect(table[1]).toMatchObject({ id: '2', injuries: 'cut hand' })
    expect(table[0].hair_color).toBe('black')
    expect(names()).toEqual(['Ana', 'ben'])
    // The form was open on the phone's own copy meanwhile.
    await useVictims.getState().edit(local, { injuries: 'cut arm' })
    expect(table[1].injuries).toBe('cut arm')
  })

  it('two people entered one after the other, both already known to command: neither is added twice', async () => {
    table = [row('1', 'Ana'), row('2', 'Ben'), row('3', 'Cy')]
    await enter('Ben', { injuries: 'cut hand' })
    await enter('Cy', { hair_color: 'grey' })
    await load()
    expect(table).toHaveLength(3)
    expect(table).toMatchObject([{ name: 'Ana' }, { id: '2', injuries: 'cut hand' }, { id: '3', hair_color: 'grey' }])
    expect(names()).toEqual(['Ana', 'Ben', 'Cy'])
  })

  it('the same person entered again by the next crew on this phone is still not added twice', async () => {
    table = [row('1', 'Ana'), row('2', 'Ben')]
    await enter('Ben')
    await load()
    useVictims.getState().clearLocal()
    await enter('Ben', { hair_color: 'grey' })
    await load()
    expect(table).toHaveLength(2)
    expect(table[1].hair_color).toBe('grey')
  })

  it('two people of one name stay two people', async () => {
    table = [row('1', 'John')]
    await enter('John')
    await enter('John', { hair_color: 'red' })
    await load()
    expect(table).toHaveLength(2)
    expect(table[1]).toMatchObject({ name: 'John', hair_color: 'red' })
  })

  it('one command knows and one without a name: the second is another person', async () => {
    table = [row('1', 'Ana')]
    await enter('Ana')
    await enter('', { hair_color: 'red' })
    await load()
    expect(table).toHaveLength(2)
    expect(table[0].hair_color).not.toBe('red')
  })

  it('somebody else is added', async () => {
    table = [row('1', 'Ana')]
    await enter('Ben')
    await load()
    expect(table.map((r) => r.name)).toEqual(['Ana', 'Ben'])
  })

  it('without a name and with several on the list the crew decides', async () => {
    table = [row('1', 'Ana'), row('2', 'Ben')]
    await enter('', { hair_color: 'red' })
    await load()
    expect(table).toHaveLength(2)
    expect(useVictims.getState().failed).toMatchObject([{ reason: expect.stringContaining('already has 2 people') }])
    await useVictims.getState().retryFailed()
    expect(table).toHaveLength(3)
  })
})

describe('what an older version of the app left on the phone', () => {
  const upgrade = async (state: object) => {
    localStorage.setItem('navmate.victims.v1', JSON.stringify({ state, version: 0 }))
    await useVictims.persist.rehydrate()
  }
  const old = (name: string) => ({ ...EMPTY_VICTIM, name })

  it('an unsent description is still sent', async () => {
    await upgrade({ drafts: { [INC]: old('Ana') }, pending: [INC], attempts: {}, failed: [] })
    expect(names()).toEqual(['Ana'])
    await load()
    expect(table.map((r) => r.name)).toEqual(['Ana'])
  })

  it('one with a field missing does not cost the others', async () => {
    await upgrade({ drafts: { [INC]: { name: 'Ana', age: '41' }, other: old('Ben') }, pending: [INC, 'other'], attempts: {}, failed: [] })
    expect(useVictims.getState().pending.map((op) => op.kind === 'create' && [op.row.name, op.row.age])).toEqual([['Ana', 41], ['Ben', null]])
  })

  it('a refused one keeps its reason', async () => {
    await upgrade({ drafts: { [INC]: old('Ana') }, pending: [], failed: [{ incidentId: INC, reason: 'no', failedAt: 'then' }] })
    expect(useVictims.getState().failed).toMatchObject([{ reason: 'no', failedAt: 'then' }])
    expect(names()).toEqual(['Ana'])
  })

  it('one already sent stays on the screen out of signal, and is not sent again', async () => {
    table = [row('1', 'Ana', { hair_color: 'black' })]
    signal(false)
    await upgrade({ drafts: { [INC]: old('Ana') }, pending: [], failed: [] })
    expect(names()).toEqual(['Ana'])
    signal(true)
    await load()
    expect(people()).toMatchObject([{ id: '1', hair_color: 'black' }])
    expect(server.asked.filter((a) => a.method !== 'GET')).toEqual([])
  })

  it('and can be corrected before the list has been read', async () => {
    table = [row('1', 'Ana')]
    signal(false)
    await upgrade({ drafts: { [INC]: old('Ana') }, pending: [], failed: [] })
    await useVictims.getState().edit(people()[0], { injuries: 'cut hand' })
    expect(people()).toMatchObject([{ name: 'Ana', injuries: 'cut hand' }])
    signal(true)
    await load()
    expect(table).toMatchObject([{ id: '1', injuries: 'cut hand' }])
  })

  it('an unsent description is not added twice when the first try got lost and the list was read meanwhile', async () => {
    table = [row('1', 'Ana')]
    await upgrade({ drafts: { [INC]: { ...old('Ana'), injuries: 'cut hand' } }, pending: [INC], attempts: {}, failed: [] })
    useVictims.setState({ people: { [INC]: [row('1', 'Ana')] } })
    await useVictims.getState().flush()
    expect(table).toMatchObject([{ id: '1', injuries: 'cut hand' }])
    expect(table).toHaveLength(1)
  })

  it.each([
    ['by name', 'Ben', [['1', 'Ana', null], ['2', 'Ben', 'cut hand']]],
    ['without a name: the first one', '', [['1', 'Ana', 'cut hand'], ['2', 'Ben', null]]],
    ['with another name: one more person', 'Cleo', [['1', 'Ana', null], ['2', 'Ben', null], [expect.any(String), 'Cleo', 'cut hand']]],
  ])('people from the new-incident form and a description of one of them, both unsent, %s', async (_, name, after) => {
    await upgrade({ drafts: { [INC]: { ...old(name), injuries: 'cut hand' } }, pending: [INC], attempts: {}, failed: [] })
    localStorage.setItem('navmate-wizard-victims', JSON.stringify({ state: { pending: [row('1', 'Ana'), row('2', 'Ben')] }, version: 0 }))
    takeOldWizardQueue()
    for (let i = 0; i < 3; i++) await useVictims.getState().flush()
    expect(table.map((r) => [r.id, r.name, r.injuries ?? null])).toEqual(after)
  })

  it('the people from the new-incident form', async () => {
    localStorage.setItem('navmate-wizard-victims', JSON.stringify({ state: { pending: [row('1', 'Ana'), row('2', 'Ben')] }, version: 0 }))
    takeOldWizardQueue()
    expect(localStorage.getItem('navmate-wizard-victims')).toBeNull()
    await useVictims.getState().flush()
    expect(table.map((r) => r.id)).toEqual(['1', '2'])
  })
})

describe('a form that was closed by the back button or a stray tap', () => {
  const key = formKey(INC, '1')
  const typed = () => useVictims.getState().typed

  it('keeps what was typed, also after the app was closed, and sends none of it', async () => {
    table = [row('1', 'Ana')]
    await load()
    const opened = draftOf(people()[0])
    useVictims.getState().keepTyped(key, typedOn(opened, { ...opened, hair_color: 'grey, long' }))
    expect(typed()).toEqual({ [key]: { hair_color: 'grey, long' } })
    expect(JSON.parse(localStorage.getItem('navmate.victims.v1')!).state.typed).toEqual({ [key]: { hair_color: 'grey, long' } })
    await useVictims.getState().flush()
    expect(server.asked.filter((a) => a.method !== 'GET')).toEqual([])
  })

  it('opens again over what command has put there since', async () => {
    table = [row('1', 'Ana')]
    await load()
    const opened = draftOf(people()[0])
    useVictims.getState().keepTyped(key, typedOn(opened, { ...opened, hair_color: 'grey' }))
    table = [row('1', 'Ana', { age: 41 })]
    await load()
    const now = draftOf(people()[0])
    const again = { ...now, ...typed()[key] }
    expect(again).toMatchObject({ name: 'Ana', age: '41', hair_color: 'grey' })
    expect(victimChanges(now, again)).toEqual({ hair_color: 'grey' })
  })

  it('a box put back as it was is not a change', () => {
    const opened = { ...EMPTY_VICTIM, name: 'Ana' }
    useVictims.getState().keepTyped(key, typedOn(opened, { ...opened }))
    expect(typed()).toEqual({})
  })

  it('stays with the person who typed it when the phone is handed over', async () => {
    useVictims.setState({ ownerId: 'someone-else', typed: { [key]: { hair_color: 'grey' } } })
    await load()
    expect(typed()).toEqual({})
    expect(JSON.parse(localStorage.getItem('navmate.stash.victims.someone-else')!).typed).toEqual({ [key]: { hair_color: 'grey' } })
  })

  it('follows a person who turned out to be on the list already', async () => {
    signal(false)
    await useVictims.getState().add(INC, [victimRow({ ...EMPTY_VICTIM, name: 'Ana' }, INC)])
    const here = people()[0].id
    useVictims.getState().keepTyped(formKey(INC, here), { hair_color: 'grey' })
    table = [row('1', 'Ana')]
    signal(true)
    await useVictims.getState().flush()
    expect(typed()).toEqual({ [key]: { hair_color: 'grey' } })
  })
})

describe('an immersion suit, which the clock counts as command does', () => {
  const p = (name: string, clothing_type: string, over: object = {}) => row('1', name, { clothing_type, ...over })
  it.each([
    ['worn by the one person', [p('Ana', 'immersion_suit')], true],
    ['other clothing', [p('Ana', 'heavy')], false],
    ['worn by one of two alike: the other has less time', [p('Ana', 'immersion_suit'), p('Ben', 'light')], false],
    ['worn by the one with the least time', [p('Ana', 'immersion_suit', { life_jacket_type: 'none' }), p('Ben', 'light')], true],
    ['worn by somebody who is out of the water', [p('Ana', 'immersion_suit', { status: 'rescued' })], false],
    ['nobody described', [], false],
  ])('%s', (_what, list, expected) => {
    const water = { waterTempC: 12.7778, elapsedMinutes: 60, waveHeightFt: null }
    expect(leastTime(list as VictimRow[], water)?.estimate?.suit ?? false).toBe(expected)
  })
})

describe('on a phone that is handed over', () => {
  it('the next person sees none of it, and it comes back with its owner', async () => {
    signal(false)
    useVictims.setState({ ownerId: 'someone-else', people: { [INC]: [row('1', 'Ana')] }, pending: [{ kind: 'create', row: row('2', 'Ben') }] })
    await load()
    expect(people()).toEqual([])
    expect(useVictims.getState().pending).toEqual([])
    expect(JSON.parse(localStorage.getItem('navmate.stash.victims.someone-else')!).pending).toHaveLength(1)
  })
})

describe('the survival clock with several people', () => {
  const p = (name: string, has_life_jacket: boolean, status = 'missing', life_jacket_type = '') =>
    row('1', name, { has_life_jacket, status, life_jacket_type })
  it.each([
    ['nobody described', [], { jacket: 'unknown', who: null }],
    ['one person', [p('Ana', true)], { jacket: 'worn', who: null }],
    ['the one nobody asked about has less time than one with a jacket', [p('Ana', true), p('Ben', false)], { jacket: 'unknown', who: 'Ben' }],
    ['the one with no jacket has the least time', [p('Ana', false), p('Ben', false, 'missing', 'none')], { jacket: 'none', who: 'Ben' }],
    ['one only held comes before one nobody asked about', [p('Ana', false), p('Ben', true, 'missing', 'type_iv')], { jacket: 'type_iv', who: 'Ben' }],
    ['with the water not known every jacket that is worn counts alike', [p('Ana', true, 'missing', 'type_i'), p('Ben', true)], { jacket: 'type_i', who: '2 of 2 people' }],
    ['a rescued one no longer counts', [p('Ana', true), p('Ben', false, 'rescued')], { jacket: 'worn', who: 'Ana' }],
    ['several alike', [p('Ana', false), p('', false), p('Cho', true)], { jacket: 'unknown', who: '2 of 3 people' }],
    ['found but still in the water', [p('Ana', false, 'located')], { jacket: 'unknown', who: null }],
    ['nobody left to run it for', [p('Ana', false, 'rescued'), p('Ben', false, 'recovered')], null],
  ])('%s', (_what, list, expected) => {
    const least = leastTime(list as VictimRow[])
    expect(least && { jacket: least.jacket, who: least.who }).toEqual(expected)
  })
  // Nobody knows anything about them, so one of them may have the least time of
  // all. The clock said only the time of two people in jackets, of five.
  it.each([
    ['three of five, with the two on the list in jackets', [p('Cal', true), p('Dee', true)], 3, { jacket: 'unknown', who: '3 people not on the list' }],
    ['one of them', [p('Cal', true)], 1, { jacket: 'unknown', who: 'somebody not on the list' }],
    ['somebody on the list with less time still comes first', [p('Cal', false, 'missing', 'none')], 3, { jacket: 'none', who: 'Cal' }],
    ['alike with one on the list: counted together', [p('Cal', false), p('Dee', true)], 3, { jacket: 'unknown', who: '4 of 5 people' }],
    ['those on the list are out', [p('Cal', true, 'rescued')], 2, { jacket: 'unknown', who: 'somebody not on the list' }],
  ])('reported and not on the list: %s', (_what, list, notListed, expected) => {
    const least = leastTime(list as VictimRow[], undefined, notListed)
    expect(least && { jacket: least.jacket, who: least.who }).toEqual(expected)
  })
  it('the others are all counted, those who are not on the list too', () => {
    const out = { ...p('Cal', false, 'missing', 'none'), victim_state: 'unconscious' }
    const least = leastTime([out, p('Dee', true)] as VictimRow[], { waterTempC: 12.8, elapsedMinutes: 20, waveHeightFt: null }, 3)
    expect(least).toMatchObject({ who: 'Cal', others: expect.stringMatching(/^4 others: /) })
  })
})

it('the handoff file carries every person', () => {
  const victims = [row('1', 'Ana'), row('2', 'Ben')]
  const out = JSON.stringify(
    incidentHandoff({ incident: { id: INC, incident_number: 'INC-1' }, records: [], waypoints: [], exportedAt: new Date(0), victims } as never),
  )
  expect(out).toContain('Ana')
  expect(out).toContain('Ben')
})
