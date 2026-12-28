import { describe, it, expect, vi, beforeEach } from 'vitest'

/*
 * A crew sets its distance unit once, in Settings. The Track and ETA screens
 * each had a picker of their own, which started at nautical miles whatever
 * the setting said, so the same trip read 1.00 NM here and 1.85 km there.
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
  ;(globalThis as Record<string, unknown>).window = globalThis
  Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true })
})

vi.mock('zustand', async (orig) => {
  const real = await orig<typeof import('zustand')>()
  const { createStore } = await import('zustand/vanilla')
  const make = (init: never) => {
    const api = createStore(init)
    const hook = (sel: (s: unknown) => unknown = (x) => x) => sel(api.getState())
    return Object.assign(hook, api)
  }
  const create = (init?: never) => (init ? make(init) : make)
  return { ...real, create }
})

import { createElement, type FunctionComponent } from 'react'
import { renderToString } from 'react-dom/server'
import type { Fix } from '@/lib/types'
import { useTracker } from '@/store/useTracker'
import { useUnits } from '@/store/useUnits'
import { EtaTab } from '@/tabs/EtaTab'
import { TrackTab } from '@/tabs/TrackTab'

const html = (el: FunctionComponent) => renderToString(createElement(el)).replace(/<!-- -->/g, '')
const at = (lat: number, timestamp: number): Fix =>
  ({ lat, lon: -94.8, accuracy: 5, speed: null, heading: null, altitude: null, timestamp }) as unknown as Fix

beforeEach(() => {
  // One minute of latitude: one nautical mile, 1.852 km, 1.15 statute miles.
  useTracker.setState({ trail: [at(29.3, 0), at(29.3 + 1 / 60, 600_000)] } as never)
})

describe('the distance unit in Settings', () => {
  it.each([
    ['nm', '1.00 NM'],
    ['km', '1.85 km'],
    ['mi', '1.15 mi'],
  ] as const)('%s is what the track reads in', (distance, text) => {
    useUnits.setState({ distance })
    expect(html(TrackTab)).toContain(text)
  })

  it('has no second picker on the Track or the ETA screen', () => {
    for (const el of [TrackTab, EtaTab]) expect(html(el)).not.toMatch(/<button[^>]*>km<\/button>/)
  })
})
