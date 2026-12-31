import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { phoneStorage } from '@/lib/phoneStorage'
import { supabase, errorMessage } from '@/lib/supabase'
import { mapOf, prependFrom, setAsideFor, takeUnsent } from '@/lib/accountStash'
import { currentUserId, signedInId } from '@/lib/currentUser'
import { newId } from '@/lib/newId'
import { briefly, drain, putBack, thrownAway, type FailedOp as Failed } from '@/lib/opQueue'
import { changedNothing, Refused } from '@/lib/retry'
import {
  ADD_CONDITIONS,
  ADD_MEDICAL_NOTE,
  conditionsWith,
  VICTIM_COLUMNS,
  draftOf,
  EMPTY_VICTIM,
  foundOf,
  foundPatch,
  hasNote,
  SIDE_NOTES,
  victimRow,
  victimUpdatePatch,
  type SideNote,
  type VictimDraft,
  type VictimRow,
} from '@/lib/victim'
import { isUnsentIncident, useIncidents } from '@/store/useIncidents'

/**
 * The people being looked for: every one command has on the search and every
 * one entered on this phone, in the `victims` table the two apps share.
 *
 * Each person has an id from the start, chosen on this phone when they are
 * entered here, so a correction goes to the person it is about and a retry
 * after a lost answer never adds somebody twice. Queued like everything else
 * that writes (lib/opQueue): the description is on the screen the crew is
 * searching from whether or not it has reached the server.
 */
type PendingOp =
  /** `blind`: entered before this phone had seen who is on the list. */
  | { kind: 'create'; row: VictimRow; blind?: boolean; attempts?: number }
  /** Only what was changed: the row is shared with command. */
  | { kind: 'update'; id: string; incident_id: string; patch: Record<string, unknown>; attempts?: number }
type FailedOp = Failed<PendingOp>

interface VictimState {
  /** As the server has them, by incident. No entry: not read yet. */
  people: Record<string, VictimRow[]>
  pending: PendingOp[]
  failed: FailedOp[]
  syncing: boolean
  ownerId: string | null
  /** What was typed on a person's form and not saved, by `formKey`. Never sent. */
  typed: Record<string, Partial<VictimDraft>>

  /** Keep what is on a form, or with nothing in it let go of it. */
  keepTyped: (key: string, typed: Partial<VictimDraft>) => void
  /**
   * A row may bring its own id. False when nobody is signed in and nothing
   * was kept. `firstOnIt`: this
   * phone just opened the incident, so nobody else is on the list.
   */
  add: (incidentId: string, rows: Record<string, unknown>[], firstOnIt?: boolean) => Promise<boolean>
  edit: (person: VictimRow, patch: Record<string, unknown>) => Promise<void>
  load: (incidentId: string) => Promise<void>
  flush: () => Promise<void>
  /** `which` picks by reason; without it, all of them. */
  retryFailed: (which?: (reason: string) => boolean) => Promise<void>
  discardFailed: () => void
  clearLocal: () => void
}

/** The form of one person on a search, or of the next one to be added. */
export const formKey = (incidentId: string, personId: string | null) => `${incidentId}:${personId ?? 'new'}`

const online = () => typeof navigator === 'undefined' || navigator.onLine

const rowOf = (op: PendingOp) => (op.kind === 'create' ? op.row.id : op.id)
const incidentOf = (op: PendingOp) => (op.kind === 'create' ? op.row.incident_id : op.incident_id)

const inOrder = (rows: VictimRow[]) => [...rows].sort((a, b) => a.created_at.localeCompare(b.created_at))

function applyOps(rows: VictimRow[], ops: PendingOp[], incidentId: string): VictimRow[] {
  const byId = new Map(rows.map((r) => [r.id, r]))
  for (const op of ops) {
    if (incidentOf(op) !== incidentId) continue
    const known = byId.get(rowOf(op))
    if (op.kind === 'create') byId.set(op.row.id, { ...op.row, ...known })
    else if (known) {
      // What was added to the medical list goes to command, and is not on this phone.
      byId.set(op.id, { ...known, ...Object.fromEntries(Object.entries(op.patch).filter(([k]) => k !== ADD_CONDITIONS && k !== ADD_MEDICAL_NOTE)) } as VictimRow)
    }
  }
  return inOrder([...byId.values()])
}

/** Everybody on the incident, with what this phone still has to send. */
export function peopleOf(s: Pick<VictimState, 'people' | 'pending' | 'failed'>, incidentId: string): VictimRow[] {
  return applyOps(s.people[incidentId] ?? [], [...s.failed.map((f) => f.op), ...s.pending], incidentId)
}

const NOTES = Object.keys(SIDE_NOTES) as SideNote[]

/** Only what this app shows is kept on the phone. */
const kept = (row: VictimRow): VictimRow =>
  ({
    ...Object.fromEntries(VICTIM_COLUMNS.map((k) => [k, row[k] ?? null])),
    ...Object.fromEntries(NOTES.map((n) => [n, hasNote(row, n)])),
  }) as unknown as VictimRow

const read = (incidentId: string) =>
  supabase
    .from('victims')
    .select(VICTIM_COLUMNS.join(', '))
    .eq('incident_id', incidentId)
    .order('created_at', { ascending: true })

/** Who has which side note. No answer: as this phone had it. */
async function readNotes(incidentId: string): Promise<(row: VictimRow) => VictimRow> {
  const has = await Promise.all(
    NOTES.map(async (note) => {
      const { data, error } = await supabase
        .from('victims').select('id').eq('incident_id', incidentId).contains('medical_conditions', [SIDE_NOTES[note]])
      const ids = error
        ? (useVictims.getState().people[incidentId] ?? []).filter((r) => hasNote(r, note))
        : ((data ?? []) as { id: string }[])
      return [note, new Set(ids.map((r) => r.id))] as const
    }),
  )
  return (row) => ({ ...row, ...Object.fromEntries(has.map(([note, ids]) => [note, ids.has(row.id)])) })
}

/** Entered here, and it turned out command already had them under this id. */
const became = new Map<string, string>()
/** The id this person has now: somebody entered here may have been on command's list already. */
export const personIdNow = (id: string): string => became.get(id) ?? id
/** Entered here, and not on the server yet. */
export const isUnsentPerson = (id: string): boolean => {
  const { pending, failed } = useVictims.getState()
  return [...pending, ...failed.map((f) => f.op)].some((op) => op.kind === 'create' && op.row.id === id)
}
/** Everybody on the server's list who was entered on this phone, or corrected instead. */
const entered = new Set<string>()

const nameOf = (r: Record<string, unknown>) => String(r.name ?? '').trim().toLowerCase()

/** Read by an older version of this app, which did not keep the person's id. */
const FROM_BEFORE = 'from-before'

const NOT_YOURS = 'You are not on this search any more, or command removed the person.'

/** What is said among the medical conditions is not a column. */
const BESIDE_COLUMNS = [...NOTES, ADD_CONDITIONS, ADD_MEDICAL_NOTE] as string[]

async function update(id: string, patch: Record<string, unknown>) {
  if (Object.keys(patch).length === 0) return { error: null }
  const columns = Object.fromEntries(Object.entries(patch).filter(([k]) => !BESIDE_COLUMNS.includes(k)))
  if (conditionsWith([], patch) === null) {
    const answer = await supabase.from('victims').update(columns).eq('id', id).select('id')
    return { error: changedNothing(answer, NOT_YOURS) ?? answer.error, status: answer.status }
  }
  // The list is read for the moment it takes to write it back, and not kept.
  // Written again when somebody else wrote in between.
  for (let attempt = 0; ; attempt++) {
    const now = await supabase.from('victims').select('medical_conditions, medical_condition_codes, updated_at').eq('id', id).maybeSingle()
    if (now.error) return { error: now.error, status: now.status }
    const row = now.data as { medical_conditions: string[] | null; medical_condition_codes: string[] | null; updated_at: string } | null
    if (!row) return { error: new Refused(NOT_YOURS), status: 200 }
    const codes = patch[ADD_CONDITIONS] as string[] | undefined
    const answer = await supabase
      .from('victims')
      .update({
        ...columns,
        medical_conditions: conditionsWith(row.medical_conditions ?? [], patch),
        ...(codes ? { medical_condition_codes: [...new Set([...(row.medical_condition_codes ?? []), ...codes])] } : {}),
      })
      .eq('id', id)
      .eq('updated_at', row.updated_at)
      .select('id')
    const nothing = changedNothing(answer, NOT_YOURS)
    if (!nothing || attempt >= 2) return { error: nothing ?? answer.error, status: answer.status }
  }
}

async function send(op: PendingOp) {
  if (op.kind === 'update') return update(op.id, op.patch)
  const { row } = op
  if (op.blind || useVictims.getState().people[row.incident_id] === undefined) {
    // Command's wizard very often has the same person already: correct them,
    // not add a second.
    const there = await read(row.incident_id)
    if (there.error) return { error: there.error, status: there.status }
    const rows = (there.data ?? []) as unknown as VictimRow[]
    const seen = (people: VictimRow[]) =>
      useVictims.setState((s) => ({ people: { ...s.people, [row.incident_id]: people } }))
    const name = nameOf(row)
    // Not somebody this phone has entered or corrected already: whoever was
    // entered next is another person.
    const others = rows.filter((r) => !entered.has(r.id))
    const same =
      others.find((r) => name !== '' && nameOf(r) === name) ??
      (others.length === 1 && (name === '' || nameOf(others[0]) === '') ? others[0] : undefined)
    if (same) {
      const patch = {
        ...victimUpdatePatch(draftOf(row), row.incident_id),
        ...(row.located_at ? foundPatch(String(row.status), { at: String(row.located_at), position: foundOf(row)?.position ?? null }) : {}),
      }
      const answer = await update(same.id, patch)
      if (!answer.error) {
        became.set(row.id, same.id)
        entered.add(same.id)
        seen(rows.map((r) => (r.id === same.id ? { ...r, ...patch } : r)))
      }
      return answer
    }
    seen(rows)
    if (others.length > 0 && name === '') {
      return {
        error: new Refused(
          `Command already has ${others.length} people on this search. Correct one of them, or send again to add another person.`,
        ),
      }
    }
  }
  const answer = await supabase.from('victims').upsert(row, { onConflict: 'id', ignoreDuplicates: true })
  if (!answer.error) entered.add(row.id)
  return answer
}

export const useVictims = create<VictimState>()(
  persist(
    (set, get) => ({
      people: {},
      pending: [],
      failed: [],
      syncing: false,
      ownerId: null,
      typed: {},

      keepTyped: (key, typed) => {
        const rest = { ...get().typed }
        delete rest[key]
        set({ typed: Object.keys(typed).length > 0 ? { ...rest, [key]: typed } : rest })
      },

      add: async (incidentId, rows, firstOnIt = false) => {
        const uid = await currentUserId()
        if (!uid || !takeOver(uid)) return false
        // 1 ms apart: the table's order (created_at) is the order entered.
        const base = Date.now()
        const blind = !firstOnIt && get().people[incidentId] === undefined
        set({
          people: firstOnIt ? { ...get().people, [incidentId]: get().people[incidentId] ?? [] } : get().people,
          pending: [
            ...get().pending,
            ...rows.map((r, i): PendingOp => ({
              kind: 'create',
              ...(blind ? { blind } : {}),
              row: { ...r, id: typeof r.id === 'string' ? r.id : newId(), incident_id: incidentId, created_at: new Date(base + i).toISOString() },
            })),
          ],
        })
        // Just started: nothing to wait for, the search itself goes first.
        if (firstOnIt) void get().flush()
        else await briefly(get().flush())
        return true
      },

      edit: async (person, patch) => {
        if (Object.keys(patch).length === 0) return
        const { incident_id } = person
        if (person.id === FROM_BEFORE) {
          // No id to correct by: sent as entered now, which looks them up first.
          const people = { ...get().people }
          delete people[incident_id]
          set({ people, pending: [...get().pending, { kind: 'create', blind: true, row: { ...person, ...patch, id: newId() } }] })
        } else {
          const id = became.get(person.id) ?? person.id
          set({ pending: [...get().pending, { kind: 'update', id, incident_id, patch }] })
        }
        await briefly(get().flush())
      },

      load: async (incidentId) => {
        const uid = await currentUserId()
        if (uid && !takeOver(uid)) return
        if (!online()) return
        await get().flush()
        if (!(await signedInId())) return
        // Together: a second wait would put an older list over what was sent meanwhile.
        const [{ data, error }, noted] = await Promise.all([read(incidentId), readNotes(incidentId)])
        if (error) {
          console.warn('people load failed', errorMessage(error))
          return
        }
        set({ people: { ...get().people, [incidentId]: ((data ?? []) as unknown as VictimRow[]).map(noted) } })
      },

      flush: async () => {
        await drain<PendingOp>({
          name: 'people',
          get,
          set,
          signedInId,
          row: rowOf,
          waits: (op) => isUnsentIncident(incidentOf(op)),
          send,
          landed: (op) => {
            const incidentId = incidentOf(op)
            const id = became.get(rowOf(op)) ?? rowOf(op)
            const list = get().people[incidentId] ?? []
            const known = list.some((r) => r.id === id)
            const here = op.kind === 'create' ? { ...op, row: { ...kept(op.row), id } } : op
            set({
              people: {
                ...get().people,
                // Corrected on the server instead of added: `send` has shown it.
                ...(op.kind === 'create' && known ? {} : { [incidentId]: applyOps(list, [here], incidentId) }),
              },
              typed: get().typed[formKey(incidentId, rowOf(op))] && rowOf(op) !== id
                ? Object.fromEntries(Object.entries(get().typed).map(([k, v]) => [k === formKey(incidentId, rowOf(op)) ? formKey(incidentId, id) : k, v]))
                : get().typed,
              // Later corrections go to the person it turned out to be.
              pending: get().pending.map((p) => (p !== op && p.kind === 'update' && p.id === rowOf(op) && p.id !== id ? { ...p, id } : p)),
            })
          },
        })
      },

      retryFailed: async (which) => {
        const next = putBack<PendingOp>(get(), which)
        if (!next) return
        // Refused because of who is on the list, which the crew has now seen:
        // sent again means another person.
        const seen = new Set(get().failed.filter((f) => f.op.kind === 'create' && get().people[incidentOf(f.op)]).map((f) => rowOf(f.op)))
        set({ ...next, pending: next.pending.map((p) => (p.kind === 'create' && seen.has(rowOf(p)) ? { ...p, blind: false } : p)) })
        await get().flush()
      },

      discardFailed: () => set(thrownAway<PendingOp>(get(), rowOf)),

      clearLocal: () => {
        entered.clear()
        set({ people: {}, pending: [], failed: [], ownerId: null, typed: {} })
      },
    }),
    {
      name: 'navmate.victims.v1',
      version: 1,
      storage: createJSONStorage(() => phoneStorage),
      partialize: (s) => ({ people: s.people, pending: s.pending, failed: s.failed, ownerId: s.ownerId, typed: s.typed }),
      migrate: (stored, version) => (version === 0 ? fromOneDraftPerIncident(stored) : (stored as VictimState)) as VictimState,
    },
  ),
)

/** Another account on this phone: its unsent work is set aside under it, not lost. */
function takeOver(uid: string): boolean {
  const s = useVictims.getState()
  if (s.ownerId && s.ownerId !== uid) {
    if (!setAsideFor('victims', s.ownerId, { pending: s.pending, failed: s.failed, typed: s.typed })) return false
    s.clearLocal()
  }
  const back = takeUnsent('victims', uid)
  const now = useVictims.getState()
  useVictims.setState({
    ownerId: uid,
    ...(back
      ? {
          pending: prependFrom(back, 'pending', now.pending),
          failed: prependFrom(back, 'failed', now.failed),
          typed: { ...mapOf<Partial<VictimDraft>>(back, 'typed'), ...now.typed },
        }
      : {}),
  })
  return true
}

/* What older versions of this app left on the phone and had not sent. */

/** One description per incident, with no id of the person it was about. */
function fromOneDraftPerIncident(stored: unknown) {
  const old = stored as {
    drafts?: Record<string, VictimDraft>
    pending?: string[]
    failed?: { incidentId: string; reason: string; failedAt: string }[]
  }
  const row = (incidentId: string, id: string): VictimRow => ({
    // A field missing in it must not cost the whole list.
    ...victimRow({ ...EMPTY_VICTIM, ...old.drafts![incidentId] }, incidentId),
    id,
    incident_id: incidentId,
    created_at: new Date().toISOString(),
  })
  const op = (incidentId: string): PendingOp[] =>
    old.drafts?.[incidentId] ? [{ kind: 'create', blind: true, row: row(incidentId, newId()) }] : []
  const pending = old.pending ?? []
  const failed = old.failed ?? []
  const unsent = new Set([...pending, ...failed.map((f) => f.incidentId)])
  return {
    // Stays on the screen until the list is read, which may be a trip away.
    people: Object.fromEntries(
      Object.keys(old.drafts ?? {}).filter((id) => !unsent.has(id)).map((id) => [id, [row(id, FROM_BEFORE)]]),
    ),
    ownerId: null,
    pending: pending.flatMap(op),
    failed: failed.flatMap((f) => op(f.incidentId).map((o) => ({ op: o, reason: f.reason, failedAt: f.failedAt }))),
  }
}

/** The search they belong to is on the server now: they follow at once. */
useIncidents.subscribe((now, was) => {
  if (now.pending.length < was.pending.length && useVictims.getState().pending.length > 0) void useVictims.getState().flush()
})

/**
 * The people from the new-incident wizard had a queue of their own. A
 * description still waiting for the same incident was written about the first
 * of them, unless it names another one.
 */
const OLD_WIZARD_KEY = 'navmate-wizard-victims'
export function takeOldWizardQueue(): void {
  try {
    const rows = JSON.parse(localStorage.getItem(OLD_WIZARD_KEY) ?? 'null')?.state?.pending as VictimRow[] | undefined
    if (rows?.length) {
      const list = [...rows]
      const described = (op: PendingOp) => {
        if (op.kind !== 'create' || !op.blind) return false
        const name = nameOf(op.row)
        const ours = list.filter((r) => r.incident_id === op.row.incident_id)
        const who = ours.find((r) => nameOf(r) === name) ?? (name === '' || (ours[0] && nameOf(ours[0]) === '') ? ours[0] : undefined)
        if (!who) return false
        list[list.indexOf(who)] = { ...who, ...victimUpdatePatch(draftOf(op.row), who.incident_id) }
        return true
      }
      const pending = useVictims.getState().pending.filter((op) => !described(op))
      useVictims.setState((s) => ({
        people: { ...Object.fromEntries(rows.map((r) => [r.incident_id, []])), ...s.people },
        pending: [...list.map((row): PendingOp => ({ kind: 'create', row })), ...pending],
      }))
    }
    localStorage.removeItem(OLD_WIZARD_KEY)
  } catch {
    // Nothing readable there.
  }
}
takeOldWizardQueue()
