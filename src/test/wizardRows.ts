/** Helpers for the tests of the start screen and the answers after it. */
import { emptyAnswers } from '@/lib/wizard/answers'
import type { Answers } from '@/lib/wizard/rows'

export const blank = (): Answers => emptyAnswers()

/** What the database gives back for a row this app sent: the same columns, with an id. */
export const dbIncident = (row: Record<string, unknown>): Record<string, unknown> => ({ id: 'inc', ...row })
export const addVictimId = (row: Record<string, unknown>, id: unknown): Record<string, unknown> => ({ id: id ?? 'person', ...row })
