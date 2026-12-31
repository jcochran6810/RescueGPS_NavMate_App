/**
 * A wet or gloved thumb often taps twice, and what is under it changes with
 * the first tap: a screen opens or closes, a card folds, the next question
 * comes. Without this the second tap answers a question nobody has read yet:
 * "Yes" to the life jacket became "Yes" and "Calm".
 *
 * Only that is stopped. A quick press somewhere else is an answer, and a key or
 * a screen reader (a click with no taps in it) is never held back.
 */
import { useEffect, useRef, type MouseEvent } from 'react'

/** Longer than a double tap, shorter than reading a question and pressing. */
export const SETTLE_MS = 350
/** Two taps of one thumb land closer together than two buttons are apart. */
const SAME_PLACE_PX = 48

export interface TapGuard {
  /** What is on the screen has changed. True when no tap did it: something came in. */
  changed: (now: number) => boolean
  /** A tap. False: it is the second half of a double tap, for something that is not there any more. */
  tap: (x: number, y: number, now: number) => boolean
}

export function tapGuard(): TapGuard {
  let last = { x: 0, y: 0, at: -Infinity }
  let changedAt = -Infinity
  return {
    changed(now) {
      changedAt = now
      return now - last.at > SETTLE_MS
    },
    tap(x, y, now) {
      const near = Math.hypot(x - last.x, y - last.y) < SAME_PLACE_PX
      if (near && now - changedAt < SETTLE_MS && changedAt >= last.at) return false
      last = { x, y, at: now }
      return true
    },
  }
}

const guard = tapGuard()
const stop = (e: Pick<Event, 'preventDefault' | 'stopPropagation'>) => {
  e.preventDefault()
  e.stopPropagation()
}
// Rendered to text (tests), there is no page.
if (typeof document !== 'undefined') {
  window.addEventListener(
    'click',
    (e) => {
      if (e.detail > 0 && !guard.tap(e.clientX, e.clientY, Date.now())) stop(e)
    },
    true,
  )
}

/**
 * Call with what is asked now. Returns a handler for the element around it: a
 * tap already on its way when a teammate's answer changed the question answers
 * nothing.
 */
export function useSettled(asked: string): (e: MouseEvent) => void {
  const cameInAt = useRef(-Infinity)
  const first = useRef(true)
  useEffect(() => {
    const cameIn = guard.changed(Date.now())
    if (cameIn && !first.current) cameInAt.current = Date.now()
    first.current = false
  }, [asked])
  return (e) => {
    if (e.detail > 0 && Date.now() - cameInAt.current < SETTLE_MS) stop(e)
  }
}

/** For a screen that opens over the others: they change when it goes, too. */
export function useOpensAndCloses(): void {
  useEffect(() => {
    guard.changed(Date.now())
    return () => {
      guard.changed(Date.now())
    }
  }, [])
}
