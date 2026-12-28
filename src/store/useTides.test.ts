import { beforeEach, describe, expect, it, vi } from 'vitest'

/*
 * One tide table for where the boat is, one for where the route ends. The
 * second used to be loaded into the first, by the station pinned for the
 * first, and a failed download left the old one standing for the new place.
 */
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

import { tideAtPlace } from '@/lib/tides'
import { useTides } from './useTides'

const HERE = { id: 'here', name: 'Here', lat: 29, lng: -94, state: 'TX' }
const THERE = { id: 'there', name: 'There', lat: 30, lng: -94, state: 'TX' }
const PLACE = { lat: 30.05, lon: -94 }

/** What NOAA answers, and what it was asked. */
let asked: string[] = []
let answer: (station: string) => unknown = () => ({})
const time = (inHours: number) => new Date(Date.now() + inHours * 3_600_000).toISOString().slice(0, 16).replace('T', ' ')
const table = (ft: number) => ({ predictions: [{ t: time(-3), v: '0', type: 'L' }, { t: time(3), v: String(ft), type: 'H' }] })

beforeEach(() => {
  asked = []
  answer = (id) => table(id === 'here' ? 1 : 2)
  useTides.getState().reset()
  useTides.setState({ stations: [], stationsFetchedAt: null, loading: false })
  vi.stubGlobal('fetch', async (url: string) => {
    const u = new URL(url)
    const station = u.searchParams.get('station')
    asked.push(station ?? 'list')
    const body = station ? answer(station) : { stations: [HERE, THERE] }
    if (body instanceof Error) throw body
    return { ok: true, json: async () => body }
  })
})

const s = () => useTides.getState()
const atPlace = (p = PLACE) => tideAtPlace(p, s().stations, [s().dest, s().here()], new Date())

describe('the tide at the end of a route', () => {
  it('is its own station, whatever is pinned, and leaves the pinned table alone', async () => {
    await s().refresh(29, -94)
    await s().pin('here', 29, -94)
    await s().refreshDest(PLACE.lat, PLACE.lon)
    expect(s().dest?.stationId).toBe('there')
    expect(s().stationId).toBe('here')
    expect(s().extremes[1].heightFt).toBe(1)
    const tide = atPlace()
    expect(tide.state === 'ok' && [tide.station.id, tide.extremes[1].heightFt]).toEqual(['there', 2])
  })

  it('is not asked for twice when it is the station already loaded for the boat', async () => {
    await s().refresh(PLACE.lat, PLACE.lon)
    asked = []
    await s().refreshDest(PLACE.lat, PLACE.lon)
    expect(asked).toEqual([])
    expect(atPlace().state).toBe('ok')
  })

  it('is missing, not the last one, when the download for a new place fails', async () => {
    await s().refreshDest(29.05, -94)
    answer = () => new TypeError('Failed to fetch')
    await s().refreshDest(PLACE.lat, PLACE.lon)
    expect(s().destError).toMatch(/Could not reach NOAA/)
    expect(atPlace()).toMatchObject({ state: 'missing', station: { id: 'there' } })
    expect(atPlace({ lat: 29.05, lon: -94 }).state).toBe('ok')
  })

  it('is not asked for at all from a station too far away', async () => {
    await s().refreshDest(24, -94)
    expect(asked).toEqual(['list'])
    expect(atPlace({ lat: 24, lon: -94 }).state).toBe('far')
  })

  it('belongs to the newest destination when two are asked for at once', async () => {
    await Promise.all([s().refreshDest(29.05, -94), s().refreshDest(PLACE.lat, PLACE.lon)])
    expect(s().dest?.stationId).toBe('there')
    expect(s().destLoading).toBe(false)
    expect(asked.filter((a) => a === 'list')).toHaveLength(1)
  })

  it('goes with the account that signs out', async () => {
    await s().refreshDest(PLACE.lat, PLACE.lon)
    s().reset()
    expect(s().dest).toBeNull()
  })
})

it('an old list of stations is used when a new one cannot be downloaded', async () => {
  await s().refreshDest(PLACE.lat, PLACE.lon)
  useTides.setState({ stationsFetchedAt: 0, dest: null })
  vi.stubGlobal('fetch', async (url: string) => {
    if (!new URL(url).searchParams.get('station')) throw new TypeError('Failed to fetch')
    return { ok: true, json: async () => table(2) }
  })
  await s().refreshDest(PLACE.lat, PLACE.lon)
  expect(atPlace().state).toBe('ok')
})
