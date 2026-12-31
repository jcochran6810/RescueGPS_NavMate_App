/**
 * Writes what the command system SAYS about survival, read off its own screen:
 *
 *   node scripts/write-survival-words.mjs <the command repository's frontend folder>
 *
 * It renders command's survival strip for every case below, from the same
 * database rows this app reads, and keeps the words, the colours and the
 * danger in src/lib/survival.words.json. survivalWords.test.ts then renders
 * this app's strip and card for the same rows and compares the two, so a crew
 * and command never read two different things about one person.
 *
 * Run it after command changes a word, a colour or a figure of its survival
 * strip. Nothing outside this machine is asked: command's database client is
 * replaced by an empty one.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const frontend = resolve(process.argv[2] ?? '')
const { build } = createRequire(resolve(frontend, 'package.json'))('esbuild')

const dir = mkdtempSync(resolve(tmpdir(), 'survival-words-'))
const bundle = resolve(dir, 'command.mjs')
await build({
  stdin: {
    contents: `
      import { createElement } from 'react'
      import { renderToStaticMarkup } from 'react-dom/server'
      import SurvivalBanner from './features/simulation/SurvivalBanner.jsx'
      import { fromDbVictim } from './store/incidentStore.js'
      import { survivalOutlook } from './utils/survivalOutlook.js'
      export const strip = ({ people, waterF, waveFt, minutes }, atMs) => renderToStaticMarkup(createElement(SurvivalBanner, {
        survivalCountdown: survivalOutlook({
          incident: { incidentType: 'missing_person_piw', incidentTime: new Date(atMs - minutes * 60000).toISOString(), victims: people.map(fromDbVictim) },
          env: { waterTemp: { value: waterF }, waveHeight: { value: waveFt } },
          atMs,
        }),
      }))`,
    resolveDir: resolve(frontend, 'src'),
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  outfile: bundle,
  logLevel: 'error',
  jsx: 'automatic',
  define: { 'import.meta.env': '{}', 'process.env.NODE_ENV': '"production"' },
  loader: { '.js': 'jsx', '.json': 'json', '.css': 'empty', '.svg': 'text', '.png': 'empty' },
  banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
  plugins: [{
    name: 'nothing outside this machine',
    setup(b) {
      b.onResolve({ filter: /^@supabase\// }, (a) => ({ path: a.path, namespace: 'none' }))
      b.onLoad({ filter: /.*/, namespace: 'none' }, () => ({
        contents: 'const none = new Proxy(function () {}, { get: (_, k) => (k === "then" ? undefined : none), apply: () => none }); export const createClient = () => none; export default none;',
      }))
    },
  }],
})
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} }
const { strip } = await import(pathToFileURL(bundle).href)

/** One case as command's screen shows it: the colour of the strip, the danger, the risk of drowning, and the words. */
function read(c) {
  const html = strip(c, Date.UTC(2026, 0, 1, 12))
  const items = Object.fromEntries(
    [...html.matchAll(/<(div|button)[^>]*class="survival-item[^>]*>(.*?)<\/\1>/g)].map(([, , inner]) => {
      const [label, value = '', sub = ''] = [...inner.matchAll(/<span[^>]*>(.*?)<\/span>/g)].map((m) => m[1])
      return [label, { value, sub }]
    }),
  )
  const say = (label) => items[label]?.value ?? ''
  const survival = items.SURVIVAL
  return [
    /status-(\w+)/.exec(html)[1],
    say('THREAT').toLowerCase(),
    say('AIRWAY RISK').toLowerCase(),
    say('CAN HELP THEMSELVES'),
    survival.value,
    survival.sub,
    say('SHORTEST TIME'),
  ]
}

const JACKET = {
  worn: { has_life_jacket: true },
  none: { has_life_jacket: false, life_jacket_type: 'none' },
  // The column starts at false: nobody was asked.
  unknown: { has_life_jacket: false },
}
const row = (over = {}, i = 1) => ({ id: `p${i}`, status: 'missing', ...over })

const cases = []
for (const waterF of [33, 45, 55, 65, 72, 86])
  for (const jacket of Object.values(JACKET))
    for (const waveFt of [null, 2, 9])
      for (const consciousness of ['conscious', 'unconscious', null])
        for (const minutes of [5, 40, 170, 720, 1440, 4320])
          cases.push({ people: [row({ ...jacket, consciousness })], waterF, waveFt, minutes })

// No water temperature: the danger is still there.
for (const jacket of Object.values(JACKET))
  for (const consciousness of ['conscious', 'unconscious', null])
    for (const minutes of [5, 170]) cases.push({ people: [row({ ...jacket, consciousness })], waterF: null, waveFt: null, minutes })

// Everything else that is known about somebody, one at a time and together.
const about = [
  ...['type_i', 'type_ii', 'type_iii', 'type_iv', 'type_v', 'inflatable'].map((life_jacket_type) => ({ has_life_jacket: true, life_jacket_type })),
  { ...JACKET.worn, clothing_type: 'immersion_suit' },
  { ...JACKET.none, clothing_type: 'immersion_suit' },
  { ...JACKET.worn, clothing_type: 'none', age: 70 },
  { ...JACKET.worn, clothing_type: 'heavy', body_type: 'heavy' },
  { ...JACKET.worn, upper_clothing: 'swimsuit_top' },
  { ...JACKET.none, age: 4 },
  { ...JACKET.none, medical_conditions: ['age group: child'] },
  { has_life_jacket: null, medical_conditions: ['age group: over 65', 'body size: child'] },
  { ...JACKET.worn, height_cm: 180, weight_kg: 55 },
  { ...JACKET.worn, height_cm: 170, weight_kg: 100 },
  { ...JACKET.worn, victim_state: 'panicked', water_activity: 'swimming' },
  { ...JACKET.none, victim_state: 'injured', water_activity: 'struggling' },
  { ...JACKET.none, victim_state: 'calm', water_activity: 'huddle', sea_state: 'breaking' },
  { has_life_jacket: true, life_jacket_type: 'type_i', victim_state: 'unconscious' },
  { has_life_jacket: true, life_jacket_type: 'type_iii', victim_state: 'unconscious' },
  // What somebody saw them do counts before the other answer.
  { ...JACKET.none, victim_state: 'calm', consciousness: 'unconscious' },
  { ...JACKET.worn, victim_state: 'unknown', consciousness: 'unknown', sea_state: 'unknown' },
]
for (const waterF of [38, 58, 68, 78, 82])
  for (const minutes of [2, 90, 600])
    for (const one of about) cases.push({ people: [row(one)], waterF, waveFt: 5, minutes })

// Several people: whose time is shown, and what is said of the others.
const several = [
  [JACKET.worn, JACKET.none, JACKET.unknown],
  [JACKET.worn, { ...JACKET.worn, clothing_type: 'immersion_suit' }],
  [{ ...JACKET.none, victim_state: 'unconscious' }, JACKET.worn, JACKET.worn],
  [JACKET.worn, { ...JACKET.none, status: 'rescued' }],
  [JACKET.unknown, { ...JACKET.worn, consciousness: 'unconscious' }],
  [{ ...JACKET.worn, age: 8 }, JACKET.worn],
]
for (const waterF of [55, 75, 86])
  for (const minutes of [20, 500])
    for (const people of several) cases.push({ people: people.map((p, i) => row({ name: ['Ana', 'Ben', 'Cho'][i], ...p }, i + 1)), waterF, waveFt: null, minutes })

/** The same people and the same words come back often: each is written once. */
const once = () => {
  const all = []
  return { all, at: (v) => { const k = JSON.stringify(v); const i = all.indexOf(k); return i < 0 ? all.push(k) - 1 : i } }
}
const [people, said] = [once(), once()]
const rows = cases.map((c) => [people.at(c.people), c.waterF, c.waveFt, c.minutes, said.at(read(c))])
rmSync(dir, { recursive: true })

const out = fileURLToPath(new URL('../src/lib/survival.words.json', import.meta.url))
writeFileSync(out, `{
 "about": "What the command system's survival strip says, read off its screen by scripts/write-survival-words.mjs. Each case is [people, water in F, waves in ft, minutes in the water, what is said]; people and said are places in the lists.",
 "said_columns": ["colour", "threat", "drowning", "help", "main", "under", "shortest"],
 "people": [
${people.all.map((p) => `  ${p}`).join(',\n')}
 ],
 "said": [
${said.all.map((p) => `  ${p}`).join(',\n')}
 ],
 "cases": [
${rows.map((r) => `  ${JSON.stringify(r)}`).join(',\n')}
 ]
}
`)
console.log(`${rows.length} cases, ${said.all.length} different answers written to ${out}`)
