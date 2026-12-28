import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  const map = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => void map.set(k, v),
      removeItem: (k: string) => void map.delete(k),
    },
  })
})

import { runState, useTaskSteer } from './useTaskSteer'
import type { FieldAssignment } from '@/lib/command'

const TRACK = '@track: {"type":"LineString","coordinates":[[-94.8,29.3],[-94.78,29.3],[-94.78,29.31]]}'

const task = (over: Partial<FieldAssignment> = {}): FieldAssignment => ({
  id: 'a1', incident_id: 'inc', asset_id: 'unit-1', assigned_user_id: null, created_by: 'ic',
  title: 'Box 4', instructions: TRACK, segment_geom: null, pattern_type: 'parallel', track_spacing_m: 926,
  target_speed_kts: 6, priority: 'normal', status: 'assigned',
  created_at: '2026-12-28T10:00:00Z', updated_at: '2026-12-28T10:00:00Z',
  ...over,
})

const state = () => useTaskSteer.getState()

beforeEach(() => useTaskSteer.setState({ run: null }))

describe("steering command's track", () => {
  it('goes to the start point first, then on from point to point', () => {
    expect(state().start(task())).toBe(true)
    expect(state().run).toMatchObject({ title: 'Box 4', from: 'command', target: 0 })
    state().onFix({ lat: 29.29, lon: -94.8 }, 150)
    expect(state().run?.target).toBe(0)
    state().onFix({ lat: 29.3, lon: -94.8 }, 150)
    expect(state().run?.target).toBe(1)
    state().onFix({ lat: 29.3, lon: -94.78 }, 150)
    state().onFix({ lat: 29.31, lon: -94.78 }, 150)
    // The last point is the end: it does not run off the list.
    expect(state().run?.target).toBe(2)
  })

  it('keeps the point through a restart of the app', () => {
    state().start(task())
    state().setTarget(2)
    const saved = JSON.parse(localStorage.getItem('navmate.tasksteer.v1') ?? '{}') as { state: { run: { target: number } } }
    expect(saved.state.run.target).toBe(2)
  })

  it('does not start without legs', () => {
    expect(state().start(task({ instructions: 'Search the marina.', pattern_type: null }))).toBe(false)
    expect(state().run).toBeNull()
  })

  it('says when command changes the track or takes the task back, and does not move the line itself', () => {
    state().start(task())
    const run = state().run!
    const crew = { incidentId: 'inc', userId: 'me', unitId: 'unit-1' }
    expect(runState(run, [task({ status: 'searching' })], crew)).toBe('same')
    const moved = task({ instructions: TRACK.replace('29.31', '29.32') })
    expect(runState(run, [moved], crew)).toBe('changed')
    expect(runState(run, [task({ status: 'cancelled' })], crew)).toBe('gone')
    expect(runState(run, [], crew)).toBe('gone')
    // Another boat has it now: two boats must not search the same box.
    expect(runState(run, [task({ asset_id: 'unit-2' })], crew)).toBe('given')
    // Left the search, or it was closed: command took nothing back.
    expect(runState(run, [], { ...crew, incidentId: null, unitId: null })).toBe('left')
    expect(state().run).toBe(run)
  })
})
