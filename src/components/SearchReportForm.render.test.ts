import { createElement } from 'react'
import { renderToString } from 'react-dom/server'
import { beforeEach, expect, it, vi } from 'vitest'

vi.mock('@/lib/supabase', async () => (await import('@/test/fakeServer')).supabaseModule())

import { ME, server } from '@/test/fakeServer'
import { useAssignments } from '@/store/useAssignments'
import type { FieldAssignment } from '@/lib/command'
import { SearchReportForm } from './SearchReportForm'

const form = (result: 'negative' | 'positive') =>
  renderToString(createElement(SearchReportForm, { result, task: null, segment: null, onDone: () => {} }))
const send = (html: string) => /<button[^>]*>(?:(?!<button).)*?<\/button><button[^>]*>Cancel/s.exec(html)![0]

beforeEach(() => {
  vi.stubGlobal('navigator', { onLine: true })
  server.reset()
})

it('how much was searched is asked, never filled in', () => {
  expect(form('negative')).not.toContain('aria-pressed="true"')
  expect(send(form('negative'))).toMatch(/disabled=""[^>]*>Choose how much first/)
  // Somebody found goes at once.
  expect(send(form('positive'))).toMatch(/Send to command/)
  expect(send(form('positive'))).not.toMatch(/disabled=""[^>]*>Send to command/)
})

it('Complete is one tap and claims nothing about how much was searched', async () => {
  const task = { id: 't', incident_id: 'inc', assigned_user_id: ME, status: 'searching' } as FieldAssignment
  useAssignments.setState({ byIncident: { inc: [task] }, pending: [], failed: [], ownerId: ME, startedAt: {} })
  server.answer = (a) => (a.table === 'field_assignments' && a.method === 'PATCH' ? { status: 200, body: [{ id: 't', status: 'complete' }] } : undefined)
  expect(await useAssignments.getState().setStatus(task, 'complete')).toBe(true)
  expect(server.sent('field_assignments', 'PATCH')).toEqual([{ status: 'complete' }])
  expect(server.sent('search_efforts')).toEqual([])
})
