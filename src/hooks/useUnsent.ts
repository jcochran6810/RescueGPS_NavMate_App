import { useSyncExternalStore } from 'react'
import { onUnsentChange, unsent, type Unsent } from '@/lib/unsent'

let last: { key: string; value: Unsent } | null = null

/** The same object for as long as nothing in it changed. */
function current(): Unsent {
  const value = unsent()
  const key = JSON.stringify(value)
  if (last?.key !== key) last = { key, value }
  return last.value
}

/** What waits on this phone and what the server refused, live. */
export const useUnsent = (): Unsent => useSyncExternalStore(onUnsentChange, current)
