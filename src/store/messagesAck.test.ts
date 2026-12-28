import { describe, it, expect, vi, beforeEach } from 'vitest'
import type { FieldMessage } from '@/lib/command'

/**
 * An acknowledged emergency must never come back.
 *
 * The stand-in below answers the way the shared database does: a receipt on a
 * message to everybody is refused by the row rules, and a refused UPDATE comes
 * back as success with nothing changed.
 */
let readsTable: 'missing' | 'there' = 'missing'
/** Runs once while the next write is on its way. */
let meanwhile: (() => void) | null = null
/** The phone thinks it is online and nothing gets out. */
let deadSignal = false
const writes: { table: string; op: string; row: Record<string, unknown>; opts?: unknown }[] = []

vi.mock('@/lib/supabase', () => ({
  errorMessage: (e: unknown) => String((e as { message?: string })?.message ?? e),
  supabase: {
    auth: { getSession: async () => ({ data: { session: { user: { id: 'me' } } } }) },
    from: (table: string) => ({
      upsert: async (row: Record<string, unknown>, opts: unknown) => {
        // As supabase-js hands it back: not thrown, and not a TypeError.
        if (deadSignal) return { error: { message: 'TypeError: Failed to fetch', details: '', hint: '', code: '' } }
        writes.push({ table, op: 'upsert', row, opts })
        const now = meanwhile
        meanwhile = null
        now?.()
        if (table === 'field_message_reads' && readsTable === 'missing') {
          return { error: { code: 'PGRST205', message: "Could not find the table 'public.field_message_reads' in the schema cache" } }
        }
        return { error: null }
      },
      update: (row: Record<string, unknown>) => ({
        eq: () => ({
          is: async () => {
            writes.push({ table, op: 'update', row })
            return { error: null }
          },
        }),
      }),
    }),
  },
}))

import { pendingEmergency, isIncoming, isStandDown, standDownText } from '@/lib/command'
import { useMessages, visibleMessages } from './useMessages'

const message = (over: Partial<FieldMessage> = {}): FieldMessage => ({
  id: 'm1', client_id: null, incident_id: 'inc', sender_id: 'ic', recipient_id: null,
  recipient_asset_id: null, body: 'All boats return to harbor', priority: 'emergency',
  thread_id: null, in_reply_to: null, delivered_at: null, read_at: null,
  created_at: '2026-12-28T10:00:00Z', ...over,
})

const shown = () => {
  const s = useMessages.getState()
  return visibleMessages(s.byIncident.inc ?? [], s.outbox, s.receipts, 'inc', s.seen)
}
const alarm = () => pendingEmergency(shown(), 'me', 'unit-1')

beforeEach(() => {
  writes.length = 0
  readsTable = 'missing'
  deadSignal = false
  vi.stubGlobal('navigator', { onLine: true })
  useMessages.setState({
    byIncident: { inc: [message()] }, outbox: [], receipts: [], failed: [], seen: {}, noReadsTable: false,
    syncing: false, ownerId: 'me',
  })
})

describe('an emergency to everybody', () => {
  it.each(['missing', 'there'] as const)('stays acknowledged after the receipt went out (receipts table %s)', async (t) => {
    readsTable = t
    expect(alarm()?.id).toBe('m1')
    for (let i = 0; i < 3; i += 1) {
      const m = shown()[0]
      useMessages.getState().markRead(m)
      await useMessages.getState().flush()
      await useMessages.getState().flush()
      expect(alarm()).toBeNull()
    }
    expect(useMessages.getState().receipts).toEqual([])
  })

  it('stays acknowledged when the server sends its own unread copy again', async () => {
    useMessages.getState().markRead(shown()[0])
    await useMessages.getState().flush()
    // A reload of the list, with read_at still empty on the server.
    useMessages.setState({ byIncident: { inc: [message()] } })
    expect(alarm()).toBeNull()
    expect(shown()[0].read_at).not.toBeNull()
  })

  it('is acknowledged in the person\'s own receipt row, never on the message', async () => {
    readsTable = 'there'
    useMessages.getState().markRead(shown()[0])
    await useMessages.getState().flush()
    const rows = writes.filter((w) => w.table === 'field_message_reads')
    expect(rows.some((w) => w.row.read_at)).toBe(true)
    for (const w of rows) {
      expect(w.row).toMatchObject({ message_id: 'm1', user_id: 'me' })
      expect(w.opts).toEqual({ onConflict: 'message_id,user_id' })
    }
    expect(writes.some((w) => w.table === 'field_messages')).toBe(false)
  })

  it('command learns of an answer given on a weak signal, however many tries it takes', async () => {
    readsTable = 'there'
    deadSignal = true
    useMessages.getState().markRead(shown()[0])
    for (let i = 0; i < 10; i += 1) await useMessages.getState().flush()
    expect(alarm()).toBeNull()
    deadSignal = false
    await useMessages.getState().flush()
    expect(writes.some((w) => w.table === 'field_message_reads' && w.row.read_at)).toBe(true)
    expect(useMessages.getState().receipts).toEqual([])
  })

  it('is not marked delivered over and over', async () => {
    useMessages.getState().markDelivered('inc', 'me', 'unit-1')
    await useMessages.getState().flush()
    const sent = writes.length
    useMessages.getState().markDelivered('inc', 'me', 'unit-1')
    await useMessages.getState().flush()
    expect(writes.length).toBe(sent)
    // Delivered is not read: the alert is still up.
    expect(alarm()?.id).toBe('m1')
  })
})

describe('a message to one person or one unit', () => {
  it('keeps using the message\'s own read_at', async () => {
    useMessages.setState({ byIncident: { inc: [message({ recipient_id: 'me' })] } })
    useMessages.getState().markRead(shown()[0])
    await useMessages.getState().flush()
    expect(writes.filter((w) => w.table === 'field_messages').map((w) => Object.keys(w.row)[0])).toEqual(['delivered_at', 'read_at'])
    expect(writes.some((w) => w.table === 'field_message_reads')).toBe(false)
    expect(shown()[0].read_at).not.toBeNull()
  })

  it('to a unit: on the message for command today, and in the reader\'s own row', async () => {
    readsTable = 'there'
    useMessages.setState({ byIncident: { inc: [message({ recipient_asset_id: 'unit-1' })] } })
    useMessages.getState().markRead(shown()[0])
    await useMessages.getState().flush()
    expect(new Set(writes.map((w) => w.table))).toEqual(new Set(['field_messages', 'field_message_reads']))
  })
})

describe('the queue', () => {
  it('sends a message written while the one before it is still going', async () => {
    const { send } = useMessages.getState()
    const first = send('inc', 'one')
    const second = send('inc', 'two')
    await Promise.all([first, second])
    expect(writes.filter((w) => w.table === 'field_messages').map((w) => w.row.body)).toEqual(['one', 'two'])
    expect(useMessages.getState().outbox).toEqual([])
  })

  it('does not lose one written while the live copy of the last is coming in', async () => {
    const { send } = useMessages.getState()
    meanwhile = () => {
      // While "one" is on its way: its live copy comes back and takes it out
      // of the outbox, and the crew writes "two".
      const one = useMessages.getState().outbox[0].message
      useMessages.setState({ outbox: [{ message: { ...one, client_id: 'c2', id: 'local:c2', body: 'two' } }] })
    }
    await send('inc', 'one')
    await useMessages.getState().flush()
    const bodies = writes.filter((w) => w.table === 'field_messages').map((w) => w.row.body)
    expect(bodies).toContain('two')
  })
})

describe('who has read it', () => {
  it('an emergency to a unit is answered by each person on it', () => {
    const m = message({ recipient_asset_id: 'unit-1', read_at: '2026-12-28T10:01:00Z' })
    useMessages.setState({ byIncident: { inc: [m] } })
    expect(alarm()?.id).toBe('m1')
    useMessages.getState().markRead(shown()[0])
    expect(alarm()).toBeNull()
    // Command's own view of the message is not touched: somebody read it at 10:01.
    expect(useMessages.getState().byIncident.inc[0].read_at).toBe('2026-12-28T10:01:00Z')
  })

  it('a Stand Down takes the screen whatever its priority says', () => {
    useMessages.setState({ byIncident: { inc: [message({ priority: 'urgent', body: 'STAND DOWN: Return to harbor.' })] } })
    expect(alarm()?.id).toBe('m1')
    expect(standDownText(alarm()!)).toBe('Return to harbor.')
    expect(isStandDown(message({ body: 'Do not stand down yet' }))).toBe(false)
  })
})

it('another account on this phone has not read what the first one read', async () => {
  useMessages.getState().markRead(shown()[0])
  await useMessages.getState().flush()
  useMessages.getState().clearLocal()
  useMessages.setState({ byIncident: { inc: [message()] }, ownerId: 'other' })
  expect(isIncoming(shown()[0], 'other', null)).toBe(true)
  expect(shown()[0].read_at).toBeNull()
})
