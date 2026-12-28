import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  const m = new Map<string, string>()
  ;(globalThis as { localStorage?: Storage }).localStorage = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    clear: () => m.clear(),
    key: (i: number) => [...m.keys()][i] ?? null,
    get length() {
      return m.size
    },
  } as Storage
})

import { projectPosition } from '@/lib/sar'
import { expandingSquare, sectorSearch } from '@/lib/search'
import { movedTooFarNM, useSearchPlan, type PatternRun } from './useSearchPlan'

const C = { lat: 29.5, lon: -94.8 }
const plan = expandingSquare(C, 0.4, 8, 0)
const go = (searchId: string | null) =>
  useSearchPlan.getState().start(searchId, { plan, centre: C, centreLabel: 'the datum', covers: '' })
const at = (p: { lat: number; lon: number }) => useSearchPlan.getState().onFix({ ...p, speed: 5, heading: 0, accuracy: 5 } as never, 300)
const state = () => useSearchPlan.getState()

beforeEach(() => {
  localStorage.clear()
  state().reset()
})

describe('steering a pattern', () => {
  it('goes on point by point, and stays where it was laid', () => {
    go('inc')
    for (let i = 0; i < plan.points.length; i++) at(plan.points[i])
    expect(state().run!.target).toBe(plan.points.length - 1)
    expect(state().run!.plan.points).toEqual(plan.points)
  })
  it('the boat somewhere else moves neither the pattern nor the point', () => {
    go('inc')
    at(projectPosition(C.lat, C.lon, 45, 6))
    expect(state().run).toMatchObject({ target: 0, plan })
  })
  it('is still there after the app was closed, with the choices', async () => {
    state().setPattern('inc', { spacing: '0.3', sea: 'rough' })
    go('inc')
    state().setTarget(5)
    const kept = localStorage.getItem('navmate.searchplan.v1')!
    state().reset()
    localStorage.setItem('navmate.searchplan.v1', kept)
    await useSearchPlan.persist.rehydrate()
    expect(state().run).toMatchObject({ target: 5, plan: { code: 'SS' } })
    expect(state().pattern).toMatchObject({ spacing: '0.3', sea: 'rough' })
  })
  it('stops on Stop, and keeps the choices', () => {
    state().setPattern('inc', { spacing: '0.3' })
    go('inc')
    state().setTarget(null)
    expect(state().run).toBeNull()
    expect(state().pattern.spacing).toBe('0.3')
  })
})

describe('a plan belongs to one search and one person', () => {
  it('made before an incident was opened, it goes with the incident', () => {
    go(null)
    state().bindSearch('inc')
    expect(state().run).not.toBeNull()
  })
  it('another search, or the end of this one, clears it', () => {
    for (const next of ['other', null]) {
      go('inc')
      state().setOwnCentre('inc', { ...C, atMs: 1, accuracyM: 5 })
      state().bindSearch(next)
      expect(state()).toMatchObject({ searchId: next, run: null, ownCentre: null, jacket: null })
      state().reset()
    }
  })
  it('a choice made on another search does not bring the old pattern along', () => {
    go('inc')
    state().setPattern('other', { spacing: '1' })
    expect(state()).toMatchObject({ searchId: 'other', run: null, pattern: { spacing: '1' } })
  })
  it('somebody else signs in: gone. The same person again: kept', () => {
    state().bindOwner('ana')
    go('inc')
    state().bindOwner('ana')
    expect(state().run).not.toBeNull()
    state().bindOwner('ben')
    expect(state()).toMatchObject({ ownerId: 'ben', run: null })
  })
})

it('asks about a moved datum at a fifth of the way to the furthest corner', () => {
  const run = (p: typeof plan) => ({ plan: p, centre: C }) as PatternRun
  // Legs of a sector search are 2 NM: 0.4. Never under a tenth of a mile.
  expect(movedTooFarNM(run(sectorSearch(C, 2, 0)))).toBeCloseTo(0.4, 4)
  expect(movedTooFarNM(run(expandingSquare(C, 0.05, 8, 0)))).toBeCloseTo(0.1, 6)
})
