import { beforeEach, expect, it, vi } from 'vitest'
import { words } from '@/test/screen'

vi.mock('zustand', async (orig) => (await import('@/test/plainStores')).plainStores(orig))
vi.mock('@/lib/supabase', async () => (await import('@/test/fakeServer')).supabaseModule())
// It also asks what is still unsent, which cannot be drawn without a browser.
vi.mock('@/components/NotAccepted', () => ({ NotAccepted: () => null }))

import { ME, server } from '@/test/fakeServer'
import { AssignmentsCard } from '@/components/AssignmentsCard'
import type { FieldAssignment } from '@/lib/command'
import type { Incident } from '@/lib/types'
import { useAssignments } from './useAssignments'
import { useAuth } from './useAuth'
import { useIncidents } from './useIncidents'

const now = new Date().toISOString()
const task = (over: Partial<FieldAssignment> = {}): FieldAssignment => ({
  id: 'a1', incident_id: 'inc', asset_id: null, assigned_user_id: null, created_by: 'ic', title: 'Check the north jetty',
  instructions: null, segment_geom: null, pattern_type: null, track_spacing_m: null, target_speed_kts: null,
  priority: 'normal', status: 'assigned', created_at: now, updated_at: now, ...over,
})
const screen = () => words(AssignmentsCard)
const at = (id: string) => useAssignments.getState().byIncident.inc.find((a) => a.id === id)

beforeEach(() => {
  server.reset()
  vi.stubGlobal('navigator', { onLine: true })
  useAuth.setState({ user: { id: ME }, session: null, ready: true } as never)
  useIncidents.setState({
    cache: [{ id: 'inc', client_id: 'inc', incident_number: 'INC-1', status: 'active', created_by: 'ic', created_at: now, updated_at: now } as Incident],
    pending: [], failed: [], currentIncidentId: 'inc', ownerId: ME,
  })
  useAssignments.setState({ byIncident: { inc: [task()] }, pending: [], failed: [], took: [], ownerId: ME })
})

it('a task command left open can be taken, and says it is for any crew', () => {
  expect(screen()).toMatch(/Check the north jetty.*For any crew.*Take this task/)
  expect(screen()).not.toContain('Another unit')
  useAssignments.setState({ byIncident: { inc: [task({ asset_id: 'unit-9' })] } })
  expect(screen()).toContain('Another unit')
  expect(screen()).not.toContain('Take this task')
  for (const over of [{ status: 'complete' as const }, { assigned_user_id: ME }]) {
    useAssignments.setState({ byIncident: { inc: [task(over)] } })
    expect(screen()).not.toContain('Take this task')
  }
})

it('the server decides who has it, and the list shows it at once', async () => {
  let owner: Partial<FieldAssignment> = { assigned_user_id: ME }
  let says = 'yours'
  server.answer = (a) =>
    a.table === 'rpc/navmate_take_task' ? { status: 200, body: JSON.stringify(says) }
      : a.table === 'field_assignments' ? { status: 200, body: [task(owner)] } : undefined
  expect(await useAssignments.getState().take(task())).toBe('yours')
  expect(server.sent('rpc/navmate_take_task')).toEqual([{ p_task: 'a1' }])
  expect(server.sent('field_assignments', 'PATCH')).toEqual([])
  expect(at('a1')?.assigned_user_id).toBe(ME)
  expect(useAssignments.getState().took).toEqual(['a1'])
  expect(screen()).toMatch(/Yours.*En route/)

  useAssignments.setState({ byIncident: { inc: [task()] }, took: [] })
  owner = { asset_id: 'unit-9' }
  says = 'taken'
  expect(await useAssignments.getState().take(task())).toBe('taken')
  expect(at('a1')?.asset_id).toBe('unit-9')
  expect(useAssignments.getState().took).toEqual([])
})

it('says so when it cannot be asked, and never keeps it to send later', async () => {
  server.answer = (a) =>
    a.table === 'rpc/navmate_take_task' ? { status: 404, body: { code: 'PGRST202', message: 'Could not find the function' } } : undefined
  expect(await useAssignments.getState().take(task())).toBe('not_ready')
  server.answer = () => ({ status: 503, body: 'down' })
  expect(await useAssignments.getState().take(task())).toBe('error')
  vi.stubGlobal('navigator', { onLine: false })
  server.asked.length = 0
  expect(await useAssignments.getState().take(task())).toBe('offline')
  expect(server.asked).toEqual([])
  expect(useAssignments.getState()).toMatchObject({ pending: [], took: [] })
})
