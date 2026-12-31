/**
 * The phone's own storage, for every store that keeps something in it.
 *
 * It holds about 5 MB. Written to directly, a full one threw out of the middle
 * of whatever was being saved: the record was in memory only, nobody was told,
 * and the queue it belonged to stopped sending. Here a write never throws.
 * When there is no room:
 *
 *   1. What can be read again from the server goes first: the tide stations,
 *      and what command sent for searches this phone is no longer on.
 *   2. Then the store's own copy of the server's lists. What the crew recorded
 *      and has not sent stays, always.
 *   3. If even that does not fit, it is kept in memory and written as soon as
 *      there is room, and the crew is told that closing the app would lose it.
 */
import { create } from 'zustand'

/** 'tight': unsent work is kept, but not the lists. 'full': some of it is in memory only. */
export type StorageLevel = 'ok' | 'tight' | 'full'
export const usePhoneStorage = create<{ level: StorageLevel }>(() => ({ level: 'ok' }))

/** Written shorter than it is, or not at all: the whole of it, as it should be. */
const owed = new Map<string, { value: string; short: boolean }>()

function real(): Storage | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : null
  } catch {
    return null
  }
}

function write(key: string, value: string): boolean {
  try {
    real()?.setItem(key, value)
    return true
  } catch {
    return false
  }
}

const TIDES = 'navmate-tides'
const INCIDENTS = 'navmate.incidents.v1'
/** What command and the crews put on each search, by store. */
const PER_SEARCH: Record<string, string[]> = {
  'navmate.messages.v1': ['byIncident'],
  'navmate.assignments.v1': ['byIncident'],
  'navmate.hazards.v1': ['byIncident'],
  'navmate.catchpoints.v1': ['byIncident'],
  'navmate.searchareas.v1': ['byIncident', 'lkpByIncident'],
  'navmate.commandconditions.v1': ['byIncident'],
  'navmate.commanddrift.v1': ['byIncident'],
  'navmate.ownunit.v1': ['units'],
  'navmate.victims.v1': ['people'],
  'navmate.answers.v1': ['byIncident'],
}
/** Every list the server has too. Never `pending`, `outbox`, `failed`, `queue`, `receipts` or the like. */
const COPIES = ['cache', 'byIncident', 'lkpByIncident', 'people', 'units', 'stations']

type Kept = { state?: Record<string, unknown> }
function parsed(raw: string | null | undefined): Kept | null {
  try {
    const v: unknown = JSON.parse(raw ?? 'null')
    return v && typeof v === 'object' ? (v as Kept) : null
  } catch {
    return null
  }
}

/** The searches this phone may still be on. */
function openSearches(): Set<string> {
  const s = parsed(owed.get(INCIDENTS)?.value ?? real()?.getItem(INCIDENTS))?.state ?? {}
  const ids = new Set<string>()
  if (typeof s.currentIncidentId === 'string') ids.add(s.currentIncidentId)
  for (const i of [...(Array.isArray(s.cache) ? s.cache : []), ...(Array.isArray(s.pending) ? s.pending.map((op) => op?.incident) : [])]) {
    if (i?.id && (i.status === 'active' || i.status === 'suspended')) ids.add(i.id)
  }
  return ids
}

function makeRoom(): void {
  const s = real()
  if (!s) return
  s.removeItem(TIDES)
  const open = openSearches()
  for (const [key, lists] of Object.entries(PER_SEARCH)) {
    const kept = parsed(s.getItem(key))
    if (!kept?.state) continue
    let less = false
    for (const name of lists) {
      const all = kept.state[name]
      if (!all || typeof all !== 'object') continue
      const now = Object.entries(all).filter(([id]) => open.has(id))
      if (now.length === Object.keys(all).length) continue
      kept.state[name] = Object.fromEntries(now)
      less = true
    }
    if (less) write(key, JSON.stringify(kept))
  }
}

/** Without the lists the server has too; null when there are none in it. */
function withoutCopies(value: string): string | null {
  const kept = parsed(value)
  const had = COPIES.filter((k) => kept?.state?.[k])
  if (!kept?.state || had.length === 0) return null
  for (const k of had) delete kept.state[k]
  return JSON.stringify(kept)
}

/** Kept elsewhere (the photos have their own place), and in memory only right now. */
const loose = new Set<string>()
export function inMemoryOnly(what: string, is: boolean): void {
  if (is) loose.add(what)
  else loose.delete(what)
  tell()
}

function tell(): void {
  const left = [...owed.values()]
  const level: StorageLevel = loose.size > 0 || left.some((o) => !o.short) ? 'full' : left.length > 0 ? 'tight' : 'ok'
  if (usePhoneStorage.getState().level !== level) usePhoneStorage.setState({ level })
}

function save(key: string, value: string): void {
  if (write(key, value)) return void owed.delete(key)
  makeRoom()
  if (write(key, value)) return void owed.delete(key)
  const short = withoutCopies(value)
  owed.set(key, { value, short: short !== null && write(key, short) })
}

/** What could not be written in full: once more. Called with every sync pass, when the queues have shrunk. */
export function saveOwed(): void {
  if (owed.size === 0) return
  for (const [key, { value }] of [...owed]) save(key, value)
  tell()
}

export const phoneStorage = {
  // The newer one is in memory while it could not be written.
  getItem: (key: string): string | null => owed.get(key)?.value ?? real()?.getItem(key) ?? null,
  setItem: (key: string, value: string): void => {
    save(key, value)
    tell()
  },
  removeItem: (key: string): void => {
    owed.delete(key)
    real()?.removeItem(key)
    tell()
  },
}
