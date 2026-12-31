import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

/*
 * One person must not be told about in two ways. survival.words.json holds
 * what the command system's own survival strip says for the same database
 * rows, read off its screen (scripts/write-survival-words.mjs). Here this
 * app's strip and card are rendered from those rows, and the words, the
 * colour, the danger and every time on them are compared.
 *
 * Only the way a time is written differs: "3h 35m" there, "3 h 35 min" here.
 */

vi.hoisted(() => {
  const m = new Map<string, string>()
  ;(globalThis as { localStorage?: Storage }).localStorage = {
    getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, String(v)), removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(), key: (i: number) => [...m.keys()][i] ?? null, get length() { return m.size },
  } as Storage
  ;(globalThis as Record<string, unknown>).window = globalThis
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true })
})
vi.mock('zustand', async (orig) => {
  const real = await orig<typeof import('zustand')>()
  const { createStore } = await import('zustand/vanilla')
  const make = (init: never) => {
    const api = createStore(init)
    return Object.assign((sel: (s: unknown) => unknown = (x) => x) => sel(api.getState()), api)
  }
  return { ...real, create: (init?: never) => (init ? make(init) : make) }
})

import { createElement, type FunctionComponent } from 'react'
import { renderToString } from 'react-dom/server'
import { SurvivalBanner } from './SurvivalBanner'
import { SurvivalCard } from './SurvivalCard'
import words from '@/lib/survival.words.json'
import type { VictimRow } from '@/lib/victim'
import { useAuth } from '@/store/useAuth'
import { useCommandConditions } from '@/store/useCommandConditions'
import { useIncidents } from '@/store/useIncidents'
import { useVictims } from '@/store/useVictims'

type Said = [colour: string, threat: string, drowning: string, help: string, main: string, under: string, shortest: string]
type Case = [people: number, waterF: number | null, waveFt: number | null, minutes: number, said: number]

const NOW = Date.UTC(2026, 0, 1, 12)
const iso = (ms: number) => new Date(ms).toISOString()
const COLOUR: Record<string, RegExp> = { good: /bg-emerald-/, warning: /bg-amber-/, critical: /bg-red-/ }

const CARD_COLOUR: Record<string, RegExp> = { good: /py-2.5 border-emerald-/, warning: /py-2.5 border-amber-/, critical: /py-2.5 border-red-/ }

const text = (html: string) => html.replace(/<!-- -->/g, '').replace(/<\/(div|p|span)>/g, ' | ').replace(/<[^>]*>/g, '').replace(/&#x27;/g, "'").replace(/\s+/g, ' ')
const html = (el: FunctionComponent) => renderToString(createElement(el))
/** Both ways of writing a time, as whole minutes: "3h 35m", "45m 30s", "2.4 h", "3 h 35 min". */
const inMinutes = (s: string) =>
  s
    .replace(/(\d+)h (\d\d)m/g, (_, h, m) => `${Number(h) * 60 + Number(m)} minutes`)
    .replace(/(\d+)m (\d\d)s/g, (_, m, sec) => `${Math.round(Number(m) + Number(sec) / 60)} minutes`)
    .replace(/([\d.]+) h (\d+) min/g, (_, h, m) => `${Number(h) * 60 + Number(m)} minutes`)
    .replace(/([\d.]+) h\b/g, (_, h) => `${Math.round(Number(h) * 60)} minutes`)
    .replace(/(\d+) min\b/g, '$1 minutes')
    .replace(/ – /g, ' to ')
    .replace(/minutes\+/g, 'minutes or more')
    .toLowerCase()

/** Command writes "1.4 h or more" for 82 minutes; everything else to the minute. */
function sameWords(ours: string, theirs: string): boolean {
  const [a, b] = [ours, theirs].map(inMinutes)
  const pattern = b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\d+ minutes/g, '(\\d+) minutes')
  const numbers = [...b.matchAll(/(\d+) minutes/g)].map((m) => Number(m[1]))
  const slack = / h or more/.test(theirs) ? 3 : 0
  return [...a.matchAll(new RegExp(pattern, 'g'))].some((m) => numbers.every((n, i) => Math.abs(Number(m[i + 1]) - n) <= slack))
}

function put([p, waterF, waveFt, minutes]: Case) {
  const at = iso(NOW - minutes * 60_000)
  useIncidents.setState({
    cache: [{ id: 'inc', client_id: 'inc', team_id: null, incident_number: 'INC-1', incident_type: 'missing_person_piw', status: 'active', lkp_lat: 29, lkp_lng: -94, lkp_time: at, incident_time: at, created_by: 'me', created_at: at, updated_at: at }],
    pending: [], failed: [], currentIncidentId: 'inc',
  } as never)
  useVictims.setState({ people: { inc: words.people[p].map((row) => ({ incident_id: 'inc', created_at: iso(NOW), ...row })) as unknown as VictimRow[] }, pending: [], failed: [] })
  useCommandConditions.setState({ byIncident: { inc: [{ valid_time: iso(NOW), water_temp_f: waterF, wave_height_ft: waveFt }] as never } })
}

/** What this app says otherwise, or nothing. */
function differences(c: Case): string[] {
  const [colour, threat, drowning, help, main, under, shortest] = words.said[c[4]] as Said
  put(c)
  const [strip, card] = [html(SurvivalBanner as never), html(SurvivalCard as never)]
  const [onStrip, onCard] = [text(strip), text(card)]
  // Command shows the window first and the time left under it, or, where no time counts, only the words.
  const window = /^\d/.test(main) ? main : (/The cold alone: ([^.]*)/.exec(under)?.[1] ?? null)
  const left = /^\d/.test(main) ? under.replace(/\. (\d+ others?: .*)$/, '') : main
  const others = /\d+ others?: .*$/.exec(under)?.[0]
  const out: string[] = []
  const must = (ok: boolean, what: string) => void (ok || out.push(what))
  must(sameWords(onStrip, left), `strip: "${left}"`)
  must(sameWords(onCard, left), `card: "${left}"`)
  must(COLOUR[colour].test(strip), `strip: colour ${colour}`)
  must(onCard.includes(`Risk of drowning: ${drowning}`), `card: risk of drowning ${drowning}`)
  must(CARD_COLOUR[colour].test(card), `card: colour ${colour}`)
  // In the first half hour command names the cold for somebody in a jacket. This app says what
  // happens to them then: cold shock, and arms and legs that give out.
  const drowns = /The cold alone|No time given/.test(onCard)
  must(drowns === (threat === 'drowning') || (drowns && /\(first 3 minutes\)|\(3 to 30 minutes\)/.test(onCard)), `card: the danger is ${threat}`)
  if (window) must(sameWords(onCard, window), `card: window ${window}`)
  if (/^\d/.test(help)) must(sameWords(onCard, help), `card: help ${help}`)
  if (help.startsWith('No')) must(onCard.includes('Now: unconscious'), 'card: unconscious now')
  if (help.startsWith('Until')) must(onCard.includes('When they tire'), 'card: until they tire')
  if (others) must(sameWords(onStrip, others) && sameWords(onCard, others), `others: ${others}`)
  // Command names the first of those with the least time; this app counts them when they are alike.
  if (shortest) must(new RegExp(`For (${shortest.split(',')[0]}|\\d of \\d people) `).test(onStrip), `strip: ${shortest}`)
  if (!/\d/.test(left.replace(/from about .*/, ''))) must(!/up to \d|\d or more/i.test(onStrip.replace(others ? /\d others?: .*/ : /$^/, '')), 'strip: a time where command gives none')
  return out
}

describe("the strip and the card say what command's strip says", () => {
  beforeAll(() => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
    useAuth.setState({ user: { id: 'me' }, session: null, ready: true } as never)
  })
  afterAll(() => void vi.useRealTimers())

  const cases = words.cases as Case[]
  it('without a water temperature: the same danger, and no time', () => {
    const wrong = cases.filter((c) => c[1] === null).flatMap((c) => {
      const [colour, , , , main] = words.said[c[4]] as Said
      put(c)
      const [strip, card] = [html(SurvivalBanner as never), html(SurvivalCard as never)]
      const [person] = words.people[c[0]] as { has_life_jacket: boolean; life_jacket_type?: string }[]
      const out: string[] = []
      // Red there is red here: on the card always, on the strip as soon as somebody has said why.
      if ((colour === 'critical') !== /bg-red-/.test(card)) out.push(`card: ${colour}`)
      if (/drown/.test(main) && !(strip.includes(main) && card.includes(main))) out.push(main)
      if (person.life_jacket_type === 'none' && !/bg-red-.*an drown/.test(strip)) out.push('strip: no life jacket')
      if (/\d (h|min) (left|or more)/.test(strip + card)) out.push('a time')
      return out.map((d) => `${JSON.stringify(person)}, ${c[3]} min: ${d}`)
    })
    expect(wrong).toEqual([])
  })
  it.each([...new Set(cases.map((c) => c[1]))].filter((f) => f !== null))('in water of %d °F', (waterF) => {
    const wrong = cases
      .filter((c) => c[1] === waterF)
      .flatMap((c) => differences(c).map((d) => `${JSON.stringify(words.people[c[0]])}, waves ${c[2]} ft, ${c[3]} min: ${d}`))
    expect(wrong.slice(0, 10), `${wrong.length} differences`).toEqual([])
  })
})
