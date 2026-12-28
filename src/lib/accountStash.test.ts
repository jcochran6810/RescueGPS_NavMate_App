import { beforeEach, expect, it, vi } from 'vitest'

/*
 * The phone changes hands a second time with its storage full. What was set
 * aside for the first crew member before must still be there at every moment:
 * the app can be closed between two writes.
 */
const { mem, seen } = vi.hoisted(() => {
  const mem = new Map<string, string>()
  const seen = { full: false, gone: 0 }
  ;(globalThis as { localStorage?: unknown }).localStorage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (seen.full) throw new DOMException('full', 'QuotaExceededError')
      mem.set(k, v)
    },
    removeItem: (k: string) => {
      seen.gone++
      mem.delete(k)
    },
  }
  return { mem, seen }
})

import { setAsideFor, takeUnsent } from '@/lib/accountStash'

beforeEach(() => {
  mem.clear()
  seen.full = false
  seen.gone = 0
})

it('a full phone does not cost the earlier work, not even for a moment', () => {
  expect(setAsideFor('waypoints', 'a', { pending: ['first'] })).toBe(true)
  seen.full = true
  expect(setAsideFor('waypoints', 'a', { pending: ['second'] })).toBe(false)
  expect(seen.gone).toBe(0)
  seen.full = false
  expect(takeUnsent('waypoints', 'a')).toEqual({ pending: ['first'] })
})

it('a second lot is added to the first in one write', () => {
  setAsideFor('waypoints', 'a', { pending: ['first'], marks: { x: 1 } })
  setAsideFor('waypoints', 'a', { pending: ['second'], marks: { y: 2 } })
  expect(seen.gone).toBe(0)
  expect(takeUnsent('waypoints', 'a')).toEqual({ pending: ['first', 'second'], marks: { x: 1, y: 2 } })
  expect(takeUnsent('waypoints', 'a')).toBeNull()
})
