/**
 * Types for answerStates.js, which is RescueGPS's file, byte for byte
 * (frontend/src/features/incident/wizardContract/): both apps read and write
 * the answers of a search with the same code.
 */
import type { Answers } from './rows'

export type AnswerValue = unknown
export interface By {
  id: string | null
  label: string | null
}
export interface Field {
  key: string
  label: string
  kind: string
  options?: string
  labels?: Record<string, string>
  onlyFor?: string[]
  when?: Record<string, unknown>
  estimate?: string
  lat?: string
  lng?: string
  feet?: string
  inches?: string
  old?: boolean
  covers?: string[]
}
export interface FieldGroup {
  id: string
  label: string
  for: string[]
  person?: boolean | 'all'
  fields: Field[]
}
export interface Entry {
  id?: string
  created_at?: string | null
  timestamp?: string | null
  details?: Record<string, unknown> | null
}
type State = 'known' | 'not_known' | 'not_asked'
export interface GivenAnswer {
  key: string
  personId: string | null
  state: State
  value: AnswerValue
  about: boolean
  from: unknown
  by: By | null
  at: string | null
  saidBy: string | null
  source: string | null
  words: string | null
  proposal: boolean
  /** What a crew sent that this answer of command's took over. */
  proposalId?: string
  id: string | null
}
/** What a crew sent that waits for command, beside what the record says now. */
export interface OpenProposal extends GivenAnswer {
  now: AnswerState
}
export interface AnswerState {
  key: string
  personId: string | null
  /** Which person, counted from 0. Null: about the search. */
  person: number | null
  group: string
  field: Field
  state: State
  value: AnswerValue
  about?: boolean
  by: By | null
  at: string | null
  saidBy: string | null
  source: string | null
  words: string | null
  previous: { state: State; value: AnswerValue; about?: boolean; by: By | null; at: string | null; saidBy?: string } | null
  two: GivenAnswer | null
  differs: GivenAnswer | null
}
export interface FactAnswer {
  label: string
  value: unknown
}
export interface Question extends AnswerState {
  question: string
  changes: string
  effect: 'drift' | 'time' | 'both' | 'none'
  answers: FactAnswer[] | null
  also?: 'number' | 'text'
  opens?: string
}
export interface AnswerDetails extends Record<string, unknown> {
  kind: 'answer'
  key: string
  personId: string | null
  state: State
  value: AnswerValue
  about?: boolean
  from: { state: State; value: AnswerValue; about?: boolean } | null
  proposal: boolean
}

export function fieldShown(answers: Answers, field: Field, incidentType?: unknown): boolean
export function groupsFor(incidentType: unknown): FieldGroup[]
export function fieldOf(key: string, incidentType: unknown): (Field & { group: string; person: boolean | 'all' }) | null
export function fieldLabel(field: Field, incidentType: unknown): string
export function optionsOf(field: Field): { value: string; label: string; sets?: Record<string, string> }[]
export function clothingChoice(person?: Answers): string | null
export function answerValue(field: Field, source?: Answers): { value: AnswerValue; about?: boolean }
export function sameAnswer(a: unknown, b: unknown): boolean
export function answersIn(entries?: Entry[]): GivenAnswer[]
export function answerStates(answers?: Answers, entries?: Entry[]): AnswerState[]
/** Is this log entry about a detail, not something that happened? */
export function isDetailEntry(e: { details?: unknown }): boolean
export function openProposals(states?: AnswerState[], entries?: Entry[]): OpenProposal[]
export function countStates(states: AnswerState[]): Record<State, number>
export function startQuestion(key: string, incidentType: unknown): string
export function keyFactStates(answers?: Answers, states?: AnswerState[]): Question[]
export function nextQuestions(answers?: Answers, entries?: Entry[], states?: AnswerState[], also?: string[]): Question[]
export function answerDetails(a: {
  key: string
  personId?: string | null
  value?: AnswerValue
  about?: boolean
  from?: AnswerDetails['from']
  source?: string
  saidBy?: string | null
  by?: By | null
  proposal?: boolean
  proposalId?: string | null
}): AnswerDetails
export function fromState(state: AnswerState | null | undefined): AnswerDetails['from']
export function startDetails(answers: Answers, how?: { source?: string; by?: By | null; via?: unknown }): Record<string, unknown> & { answers: { key: string; personId: string | null; state: State; value: AnswerValue }[] }
