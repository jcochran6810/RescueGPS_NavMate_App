/**
 * The app is one file on purpose, because a search has to start without
 * signal. So nothing may get into it that only a test needs: what the app
 * loads is followed here from its first file.
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { expect, it } from 'vitest'

const SRC = resolve(__dirname, '..')

/** Every file of ours the app loads. `import type` leaves nothing behind. */
function loaded(from: string, seen = new Set<string>()): Set<string> {
  if (seen.has(from)) return seen
  seen.add(from)
  if (!/\.(tsx?|js)$/.test(from)) return seen
  const text = readFileSync(from, 'utf8')
  for (const [, , name] of text.matchAll(/^\s*(import|export|\}|.*\bimport\()\s*(?!type\b)[^'"\n]*['"]((?:\.|@\/)[^'"]+)['"]/gm)) {
    const at = name.startsWith('@/') ? join(SRC, name.slice(2)) : join(dirname(from), name)
    const file = ['', '.ts', '.tsx', '.js', '/index.ts', '/index.tsx'].map((e) => at + e).find((f) => /\.\w+$/.test(f) && existsSync(f))
    if (file) loaded(file, seen)
  }
  return seen
}

it('the app loads no test, no fixtures and no stand-in', () => {
  const files = [...loaded(join(SRC, 'main.tsx'))].map((f) => f.slice(SRC.length + 1))
  // It did follow them.
  for (const f of ['App.tsx', 'components/StartSearch.tsx', 'lib/wizard/similarSearch.js', 'lib/wizard/wizardSchema.json', 'store/useIncidents.ts']) expect(files).toContain(f)
  expect(files.length).toBeGreaterThan(200)
  expect(files.filter((f) => /fixtures|\.test\.|^test\//.test(f))).toEqual([])
})
