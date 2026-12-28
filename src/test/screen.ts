/**
 * For tests of what a screen says, rendered to HTML without a browser.
 *
 *   import { html } from '@/test/screen'            // first: it sets up a phone with storage and no signal
 *   vi.mock('zustand', async (orig) => (await import('@/test/plainStores')).plainStores(orig))
 */
import { createElement, type FunctionComponent } from 'react'
import { renderToString } from 'react-dom/server'

const kept = new Map<string, string>()
const g = globalThis as Record<string, unknown>
g.localStorage = {
  getItem: (k: string) => kept.get(k) ?? null,
  setItem: (k: string, v: string) => void kept.set(k, String(v)),
  removeItem: (k: string) => void kept.delete(k),
  clear: () => kept.clear(),
  key: (i: number) => [...kept.keys()][i] ?? null,
  get length() {
    return kept.size
  },
}
g.window = globalThis
Object.defineProperty(globalThis, 'navigator', { value: { onLine: false }, configurable: true, writable: true })

/** The screen as the crew first sees it. */
export function html<P extends object>(el: FunctionComponent<P>, props?: P): string {
  return renderToString(createElement(el, props as P)).replace(/<!-- -->/g, '')
}

/** The same without the tags: the words only. */
export const words = <P extends object>(el: FunctionComponent<P>, props?: P): string =>
  html(el, props)
    .replace(/<[^>]+>/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/\s+/g, ' ')
