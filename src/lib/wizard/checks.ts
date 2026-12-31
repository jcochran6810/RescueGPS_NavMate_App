/** Checks on the wizard's answers that need the clock. */
import type { Answers } from './rows'
import { fieldShown, fieldsFor, localDateString, stepsFor, type WizardField } from './answers'

/** A phone's clock and command's may differ this much without either being wrong. */
export const CLOCK_SLACK_MIN = 5

export interface FutureTime {
  step: string
  key: string
  label: string
  /** The answers to change for `day`, the last day on which that time has already been. */
  fix: Answers
  day: 'today' | 'yesterday'
}

/** Times that have not come yet are no use for something that has happened. A planned arrival may be ahead. */
const MAY_BE_AHEAD = new Set(['expectedArrivalTime'])

/** The typed time as [date, "HH:MM"], or null when it is not all there. */
function typedTime(fd: Answers, f: WizardField): [string, string] | null {
  const s = (v: unknown) => (v == null ? '' : String(v))
  if (f.kind === 'datetime') {
    const [date, time] = s(fd[f.key]).split('T')
    return date && time ? [date, time.slice(0, 5)] : null
  }
  if (f.kind !== 'dateparts') return null
  const [date, h, m] = [s(fd[f.date!]), s(fd[f.hour!]), s(fd[f.minute!])]
  return date && h && m ? [date, `${h.padStart(2, '0')}:${m.padStart(2, '0')}`] : null
}

/**
 * The times typed that lie more than a few minutes ahead of this phone's clock.
 * The date boxes start at today, so 23:45 typed at half past midnight was kept
 * as a time 23 hours ahead, and the survival clock and the drift stood still.
 */
export function futureTimes(fd: Answers, nowMs: number): FutureTime[] {
  const late = nowMs + CLOCK_SLACK_MIN * 60_000
  const now = new Date(nowMs)
  const today = localDateString(now)
  const yesterday = localDateString(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))
  const at = (date: string, time: string) => new Date(`${date}T${time}`).getTime()
  return stepsFor(fd.incidentType).flatMap((step) =>
    fieldsFor(step.id).flatMap((f): FutureTime[] => {
      if (MAY_BE_AHEAD.has(f.key) || !fieldShown(fd, f)) return []
      const typed = typedTime(fd, f)
      if (!typed || !(at(...typed) > late)) return []
      const day = at(today, typed[1]) > late ? 'yesterday' : 'today'
      const date = day === 'today' ? today : yesterday
      const fix = f.kind === 'datetime' ? { [f.key]: `${date}T${typed[1]}` } : { [f.date!]: date }
      return [{ step: step.id, key: f.key, label: f.label, fix, day }]
    }),
  )
}
