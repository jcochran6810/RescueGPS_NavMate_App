/**
 * For `vi.mock('zustand', ...)` in tests that render a screen to HTML: there a
 * store always shows the state it started with, so without this the test's own
 * state is not on the screen.
 */
import { createStore } from 'zustand/vanilla'

export async function plainStores<T>(orig: () => Promise<T>): Promise<T> {
  const make = (init: never) => {
    const api = createStore(init)
    const hook = (sel: (s: unknown) => unknown = (x) => x) => sel(api.getState())
    return Object.assign(hook, api)
  }
  return { ...(await orig()), create: (init?: never) => (init ? make(init) : make) }
}
