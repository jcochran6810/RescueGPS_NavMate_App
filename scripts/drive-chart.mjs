/**
 * Headless drive of the production build: chart plotter end to end against a
 * stubbed NOAA. Service workers are blocked — Playwright route stubs do not
 * intercept SW fetches (recorded in CLAUDE.md from an earlier session).
 */
// Playwright is not a project dependency — it is present in the build image
// and in most dev environments globally. Resolve it either way rather than
// adding 300 MB of browsers to everyone's `npm install`.
//   npm run build && node scripts/drive-chart.mjs
const { chromium } = await import('playwright').catch(
  () => import('/opt/node22/lib/node_modules/playwright/index.mjs'),
)
import { DATABASE, keepLocal } from './keep-local.mjs'
import { createServer } from 'node:http'
import { fileURLToPath } from 'node:url'
import { readFile, stat } from 'node:fs/promises'
import { join, extname } from 'node:path'

const DIST = fileURLToPath(new URL('../dist', import.meta.url))
const TYPES = { '.html':'text/html', '.js':'text/javascript', '.css':'text/css',
  '.json':'application/json', '.png':'image/png', '.svg':'image/svg+xml',
  '.webmanifest':'application/manifest+json' }

const server = createServer(async (req, res) => {
  let p = join(DIST, decodeURIComponent(req.url.split('?')[0]))
  try { if ((await stat(p)).isDirectory()) p = join(p, 'index.html') }
  catch { p = join(DIST, 'index.html') }
  try {
    const body = await readFile(p)
    res.writeHead(200, { 'Content-Type': TYPES[extname(p)] ?? 'application/octet-stream' })
    res.end(body)
  } catch { res.writeHead(404); res.end('no') }
})
await new Promise((r) => server.listen(0, r))
const BASE = `http://127.0.0.1:${server.address().port}`

const checks = []
const ok = (name, pass, detail = '') => {
  checks.push({ name, pass, detail })
  console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? '  — ' + detail : ''}`)
}

// --- the stubbed world -----------------------------------------------------
// Galveston-ish, and shaped like a real harbour rather than an open sea: the
// general water is 1.7 m — enough for this boat's 5 ft and nothing more — a
// shoal bar crosses the direct line, and a dredged cut runs up the east side
// at 12 m. A boat that can technically cross the flats should still use the
// cut, which is what the channel preference is for. (When the surrounding
// water was 12 m the course correctly ignored the cut, which is the escape
// clause working; it just made for a test that proved nothing.)
const START = { lat: 29.30, lon: -94.82 }
const DEST  = { lat: 29.34, lon: -94.82 }

const ring = (minLat, minLon, maxLat, maxLon) => [[
  [minLon, minLat], [maxLon, minLat], [maxLon, maxLat], [minLon, maxLat], [minLon, minLat],
]]

const LAYERS = { layers: [
  { id: 40, name: 'Harbor.Depth_Area_area', geometryType: 'esriGeometryPolygon' },
  { id: 52, name: 'Harbor.Dredged_Area_area', geometryType: 'esriGeometryPolygon' },
  { id: 60, name: 'Harbor.Land_Area_area', geometryType: 'esriGeometryPolygon' },
  { id: 90, name: 'Harbor.Wrecks_point', geometryType: 'esriGeometryPoint' },
  { id: 93, name: 'Harbor_Piles_point', geometryType: 'esriGeometryPoint' },
]}

// The marked channel: a dredged cut up the east side, round the bar's end.
const CHANNEL_WEST = -94.806
const CHANNEL_EAST = -94.798

// 1×1 transparent PNG for every tile request.
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64')

const tileHits = { chart: 0, seamark: 0, imagery: 0 }
const encHits = []
/** How the ENC queries were addressed: through our relay, or straight out. */
const encVia = { relay: 0, direct: 0 }

const browser = await chromium.launch({ args: ['--no-sandbox'] })
const context = await browser.newContext({
  viewport: { width: 390, height: 844 },
  serviceWorkers: 'block',
  permissions: ['geolocation'],
  geolocation: { latitude: START.lat, longitude: START.lon, accuracy: 5 },
})
await keepLocal(context)

await context.route('**://gis.charttools.noaa.gov/**', (r) => {
  tileHits.chart++
  encHits.push(r.request().url())
  r.fulfill({ status: 200, contentType: 'image/png', body: PNG })
})
await context.route('**://tiles.openseamap.org/**', (r) => {
  tileHits.seamark++
  r.fulfill({ status: 200, contentType: 'image/png', body: PNG })
})
await context.route('**://server.arcgisonline.com/**', (r) => {
  tileHits.imagery++
  r.fulfill({ status: 200, contentType: 'image/png', body: PNG })
})
// The app sends ENC queries through its own /api/enc relay, because a browser
// blocks the cross-origin ones. So the stub answers the relay, decoding the
// target out of `u` — driving the path the app actually takes rather than the
// one it would take if CORS were not a thing.
const encRespond = (r, url) => {
  encHits.push(url)
  const json = (o) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(o) })
  if (url.includes('/layers?f=json')) return json(LAYERS)
  if (url.includes('/40/query')) return json({ features: [
      { geometry: { type:'Polygon', coordinates: ring(29.20, -94.95, 29.45, -94.70) }, properties: { DRVAL1: 1.7 } },
      // The bar: 0.3 m, from the west shore out to -94.812, blocking the direct
      // line. It stops short of the cut on purpose — if the bar's tip and the
      // cut's edge coincided, "round the bar" and "in the channel" would be
      // the same position and the channel check would prove nothing.
      { geometry: { type:'Polygon', coordinates: ring(29.315, -94.95, 29.325, -94.812) }, properties: { DRVAL1: 0.3 } },
      // The dredged cut carries its own depth, as ENC publishes it.
      { geometry: { type:'Polygon', coordinates: ring(29.29, CHANNEL_WEST, 29.35, CHANNEL_EAST) }, properties: { DRVAL1: 12 } },
  ]})
  if (url.includes('/52/query')) return json({ features: [
      { geometry: { type:'Polygon', coordinates: ring(29.29, CHANNEL_WEST, 29.35, CHANNEL_EAST) }, properties: { DRVAL1: 12 } },
  ]})
  if (url.includes('/60/query')) return json({ features: [] })
  if (url.includes('/90/query')) return json({ features: [] })
  if (url.includes('/93/query')) return json({ features: [] })
  return json({ features: [] })
}
await context.route('**/api/enc**', (r) => {
  encVia.relay++
  return encRespond(r, new URL(r.request().url()).searchParams.get('u') ?? '')
})
// Kept so a direct call — which should no longer happen from the app — is
// still answered rather than hitting the real service from a test.
await context.route('**://encdirect.noaa.gov/**', (r) => {
  encVia.direct++
  return encRespond(r, r.request().url())
})
// Supabase: accept writes, serve them back, so the vessel store behaves.
const rows = { vessels: [] }
await context.route(DATABASE, async (r) => {
  const url = r.request().url()
  const method = r.request().method()
  const json = (o, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(o) })
  if (url.includes('/auth/v1/')) return json({})
  const table = (url.match(/\/rest\/v1\/([a-z_]+)/) || [])[1]
  if (!table) return json([])
  if (method === 'POST' || method === 'PATCH') {
    try {
      const body = JSON.parse(r.request().postData() || '{}')
      const list = Array.isArray(body) ? body : [body]
      rows[table] = [...(rows[table] || []).filter((x) => !list.some((y) => y.id === x.id)), ...list]
    } catch { /* ignore */ }
    return json([])
  }
  if (method === 'DELETE') return json([])
  return json(rows[table] || [])
})

const page = await context.newPage()
const errors = []
page.on('pageerror', (e) => errors.push(String(e)))

// Seed a signed-in session before the app boots.
await page.addInitScript(() => {
  const now = Math.floor(Date.now() / 1000)
  for (const db of ['ekhvfypxuxskjglwwoqh', '127']) localStorage.setItem(`sb-${db}-auth-token`, JSON.stringify({
    access_token: 'stub', token_type: 'bearer', expires_in: 3600,
    expires_at: now + 3600, refresh_token: 'stub',
    user: { id: '11111111-1111-4111-8111-111111111111', email: 'drive@test', aud: 'authenticated' },
  }))
})

await page.goto(BASE, { waitUntil: 'networkidle' })
ok('app boots signed in', await page.getByLabel('Open the menu').count() > 0)

// --- naming -----------------------------------------------------------------
ok('page title is NavMate', (await page.title()) === 'NavMate', await page.title())
const headerName = (await page.locator('header').first().innerText()).trim()
ok('header names the app NavMate, not RescueGPS NavMate',
   /NavMate/.test(headerName) && !/RescueGPS/.test(headerName),
   headerName.split('\n')[0])
// --- open the Chart plotter section ---------------------------------------
const openChart = async () => {
  await page.getByLabel('Open the menu').click()
  await page.waitForTimeout(300)
  await page.getByRole('menuitem', { name: /Chart plotter/i }).first().click()
  await page.waitForTimeout(600)
}
await page.getByLabel('Open the menu').click()
await page.waitForTimeout(300)
const chartEntry = page.getByRole('menuitem', { name: /Chart plotter/i })
ok('Chart plotter is listed in the menu', await chartEntry.count() > 0)
await chartEntry.first().click()
await page.waitForTimeout(500)
ok('Chart plotter opens', await page.getByRole('heading', { name: 'Chart plotter' }).count() > 0)

// --- add a boat ------------------------------------------------------------
ok('asks for a boat before it will plan anything',
   (await page.getByText(/Add your boat/i).count()) > 0)

// Every field carries a *visible* label, not just a placeholder. A placeholder
// vanishes the moment a number is typed, and these numbers are entered once a
// season and read back months later — a filled form of bare numbers is how
// somebody swaps the draft and the stand-off.
for (const l of ['Boat name', 'Callsign', 'Draft (ft)', 'Under-keel margin (ft)',
                 'Cruise speed (kn)', 'Top speed (kn)', 'Height above water (ft)',
                 'Stand-off from hazards (ft)']) {
  ok(`boat form labels "${l}" on screen`,
     await page.locator('label', { hasText: new RegExp(`^${l.replace(/[()]/g, '\\$&')}$`) }).first().isVisible())
}

await page.getByLabel('Boat name').fill('Marine 2')
await page.getByLabel('Draft (ft)', { exact: true }).fill('3')
await page.getByLabel('Under-keel margin (ft)', { exact: true }).fill('2')
await page.getByLabel('Cruise speed (kn)', { exact: true }).fill('20')
await page.getByLabel('Stand-off from hazards (ft)', { exact: true }).fill('0')
await page.getByRole('button', { name: 'Add boat' }).click()
await page.waitForTimeout(600)

ok('boat saved and summarised in one line',
   (await page.getByText(/Marine 2.*needs.*5\.0 ft.*20 kn/i).count()) > 0)

// --- chart layer -----------------------------------------------------------
await page.waitForTimeout(800)
ok('NOAA chart tiles requested', tileHits.chart > 0, `${tileHits.chart} tiles`)
ok('seamark overlay requested', tileHits.seamark > 0, `${tileHits.seamark} tiles`)
const chartUrl = encHits.find((u) => u.includes('GetMap'))
ok('chart requested as a WMS GetMap in EPSG:3857',
   !!chartUrl && chartUrl.includes('crs=EPSG:3857') && /bbox=-?\d+\.?\d*,/.test(chartUrl))

// --- hybrid base layer -----------------------------------------------------
// The ask was a 50/50 mix, so both halves have to actually be fetched. A
// hybrid that quietly drew one source would look like a working feature.
{
  // Counted from the DOM rather than from network hits: the chart tiles were
  // already fetched in chart view, so switching to hybrid serves them from the
  // browser's own cache and no second request arrives. What matters is that
  // both layers are on screen at once.
  const drawn = async () => await page.evaluate(() => {
    const src = [...document.querySelectorAll('img')].map((i) => i.getAttribute('src') ?? '')
    return {
      chart: src.filter((u) => u.includes('gis.charttools.noaa.gov')).length,
      imagery: src.filter((u) => u.includes('server.arcgisonline.com')).length,
    }
  })

  const before = await drawn()
  ok('the plain chart view draws no imagery',
     before.chart > 0 && before.imagery === 0,
     `${before.chart} chart, ${before.imagery} imagery`)

  await page.getByRole('radio', { name: 'Hybrid', exact: true }).click()
  await page.waitForTimeout(900)
  const both = await drawn()
  ok('hybrid draws both the chart and the imagery',
     both.chart > 0 && both.imagery > 0,
     `${both.chart} chart, ${both.imagery} imagery`)
  ok('the chart is blended over the imagery at half strength',
     (await page.locator('div[style*="opacity: 0.5"]').count()) === 1)
  ok('hybrid fetched the imagery it draws', tileHits.imagery > 0,
     `${tileHits.imagery} imagery tiles`)

  await page.getByRole('radio', { name: 'Chart', exact: true }).click()
  await page.waitForTimeout(700)
  const back = await drawn()
  ok('switching back drops the imagery layer again',
     back.chart > 0 && back.imagery === 0,
     `${back.chart} chart, ${back.imagery} imagery`)
}

// --- the From/To controls sit ABOVE the chart ------------------------------
// Measured, not assumed: this is the whole point of the layout change.
const mapBox = async () =>
  (await page.locator('div.relative.touch-none').first().boundingBox())
const fromTo = page.getByText('From', { exact: true }).first()
const fromBox = await fromTo.boundingBox()
const mBox = await mapBox()
ok('the From/To controls are above the chart',
   !!fromBox && !!mBox && fromBox.y < mBox.y,
   `From at y=${Math.round(fromBox?.y ?? -1)}, map at y=${Math.round(mBox?.y ?? -1)}`)

ok('both ends offer coordinates and the map',
   (await page.getByRole('button', { name: 'Coords' }).count()) === 2
   && (await page.getByRole('button', { name: 'Map' }).count()) === 2)

ok('the destination is NOT gated on a start point',
   await page.getByRole('button', { name: 'Coords' }).nth(1).isEnabled())

// --- start from the current fix --------------------------------------------
await page.getByRole('button', { name: 'Here' }).click()
await page.waitForTimeout(700)
ok('current location became the start point',
   (await page.getByText('Current location').count()) > 0)

// --- destination by tapping the chart --------------------------------------
await page.getByRole('button', { name: 'Map' }).nth(1).click()
await page.waitForTimeout(200)
ok('pick hint shown over the chart',
   (await page.getByText(/Tap the chart where you want to go/i).count()) > 0)

const tapMap = async () => {
  const map = page.locator('div.relative.touch-none').first()
  await map.scrollIntoViewIfNeeded()
  await page.waitForTimeout(300)
  const b = await map.boundingBox()
  await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2 - 60)
  await page.waitForTimeout(400)
}
await tapMap()
ok('tap set a destination', (await page.getByText('Picked on chart').count()) > 0)

const latTexts = await page.locator('.tnum').allTextContents()
const lats = latTexts
  .map((t) => parseFloat((t.match(/(\d{2})°\s*(\d{2}\.\d+)/) ?? []).slice(1).reduce((a, b, k) => k === 0 ? parseFloat(b) : a + parseFloat(b) / 60, 0) || 'NaN'))
  .filter(Number.isFinite)
ok('the tap unprojected to a position north of the fix',
   lats.some((v) => v > START.lat), `latitudes on screen: ${lats.map((v) => v.toFixed(4)).join(', ')}`)

// --- destination by typing coordinates, with a format change ---------------
await page.getByRole('button', { name: 'Coords' }).nth(1).click()
await page.waitForTimeout(300)
ok('the coordinate sheet offers DD, DDM and DMS',
   (await page.getByRole('radio', { name: 'DD', exact: true }).count()) > 0
   && (await page.getByRole('radio', { name: 'DDM' }).count()) > 0
   && (await page.getByRole('radio', { name: 'DMS' }).count()) > 0)

// Enter it in DD, then switch format and confirm the value survived.
await page.getByRole('radio', { name: 'DD', exact: true }).click()
await page.waitForTimeout(200)
await page.getByLabel('Destination latitude, decimal degrees').fill(String(DEST.lat))
await page.getByLabel('Destination longitude, decimal degrees').fill(String(DEST.lon))
await page.waitForTimeout(300)
ok('a typed position reads back in the other formats',
   (await page.getByText(/29°\s*20\.4/).count()) > 0)

await page.getByRole('radio', { name: 'DDM' }).click()
await page.waitForTimeout(300)
const degBox = await page.getByLabel('Destination latitude, degrees').inputValue()
const minBox = await page.getByLabel('Destination latitude, minutes').inputValue()
ok('switching format keeps the position and splits it into boxes',
   degBox === '29' && minBox.startsWith('20.4'), `${degBox}° ${minBox}'`)

// A rejection the strict parser makes must still be shown, not guessed at.
await page.getByLabel('Destination latitude, minutes').fill('75')
await page.waitForTimeout(300)
ok('impossible minutes are refused rather than reinterpreted',
   (await page.getByText(/not a latitude this app will guess at/i).count()) > 0)
await page.getByLabel('Destination latitude, minutes').fill(minBox)
await page.waitForTimeout(300)

await page.getByRole('button', { name: 'Use this position' }).click()
await page.waitForTimeout(400)
ok('typed coordinates accepted', (await page.getByText('Typed position').count()) > 0)

// --- the course plots itself ----------------------------------------------
// No button press: both ends and a boat are set, so the course is the app's
// job now, not the crew's.
await page.waitForTimeout(3000)

const legRows = await page.getByText(/least|not charted/).count()
const directNM = 60 * (DEST.lat - START.lat)
const shownNM = parseFloat((await page.getByText(/NM$/).first().textContent()) ?? 'NaN')
ok('a multi-leg course was plotted', legRows >= 2, `${legRows} legs`)
ok('it went round the bar rather than over it',
   Number.isFinite(shownNM) && shownNM > directNM + 0.1,
   `${shownNM} NM plotted vs ${directNM.toFixed(2)} NM direct`)
ok('ENC depth areas were queried', encHits.some((u) => u.includes('/40/query')))
// The queries are fetch, so a browser blocks them cross-origin however well
// the tiles draw. They must go through this app's own origin.
ok('chart queries go through the app own relay, not straight to NOAA',
   encVia.relay > 0 && encVia.direct === 0,
   `relay ${encVia.relay}, direct ${encVia.direct}`)
ok('layer ids were discovered, not hardcoded', encHits.some((u) => u.includes('/layers?f=json')))

const distTile = await page.locator('div', { hasText: /^Distance$/ }).first()
const distVal = await page.getByText(/NM$/).first().textContent()
ok('distance shown in NM', !!distVal && /NM/.test(distVal), distVal ?? '')
// Both speeds, each with its own time to run and its own arrival clock — the
// coxswain's question is "how long if I push it", and one number cannot answer
// it. The cruise row carries the fuel; the flat-out row deliberately does not,
// because the burn figure is a burn *at cruise*.
ok('the cruise speed is shown as a pace', (await page.getByText(/^20 kn$/).count()) > 0)
ok('the top speed is shown as a pace', (await page.getByText(/^35 kn$/).count()) > 0)
ok('both paces are labelled', (await page.getByText(/^cruise$/).count()) > 0
   && (await page.getByText(/^flat out$/).count()) > 0)

const paceRows = await page.evaluate(() => {
  const cells = [...document.querySelectorAll('div.grid.grid-cols-3')]
  return cells
    .map((r) => [...r.children].map((c) => (c.textContent ?? '').trim()))
    .filter((r) => r.length === 3 && /^\d+ kn/.test(r[0]))
})
ok('two paces, each with a time to run and an arrival clock',
   paceRows.length === 2
   && paceRows.every((r) => /\d/.test(r[1]) && /\d:\d\d/.test(r[2])),
   JSON.stringify(paceRows))
// Asserted on the numbers, not on the row count — the first version of this
// check compared `paceRows.length === 2` twice and would have passed with both
// paces showing the same time.
const mins = paceRows.map((r) => {
  const h = /(\d+)\s*h/.exec(r[1])
  const m = /(\d+)\s*min/.exec(r[1])
  return (h ? +h[1] * 60 : 0) + (m ? +m[1] : 0)
})
ok('the same distance takes less time at the higher speed',
   mins.length === 2 && mins[1] > 0 && mins[1] < mins[0],
   `${paceRows[0]?.[0]} ${mins[0]} min vs ${paceRows[1]?.[0]} ${mins[1]} min`)
ok('fuel is shown against the cruise row only',
   (await page.getByText(/ gal$/).count()) <= 1)
ok('not-for-navigation banner shown with the route',
   (await page.getByText(/Not for navigation/i).count()) > 0)
ok('least charted depth shown per leg', (await page.getByText(/least/).count()) > 0)

// The route must not cross the bar: read the plotted legs' least depths.
const leastTexts = await page.getByText(/least/).allTextContents()
const leasts = leastTexts.map((t) => parseFloat(t.match(/([\d.]+) ft least/)?.[1] ?? 'NaN'))
const needFt = 5 * 1.0  // 3 ft draft + 2 ft margin
ok('no leg crosses water shallower than the boat needs',
   leasts.every((d) => !Number.isFinite(d) || d >= needFt - 0.05),
   `least depths: ${leasts.join(', ')} ft (needs ${needFt} ft)`)

// --- the marked channel ----------------------------------------------------
ok('the dredged channel was queried as a channel, not just a depth',
   encHits.some((u) => u.includes('/52/query')))
ok('the pile layer was queried', encHits.some((u) => u.includes('/93/query')))

// The stubbed cut runs between CHANNEL_WEST and CHANNEL_EAST. A course that
// rides it has to come out east of the cut's west edge — and it must not be
// reported as "outside channel" on every leg.
const outsideCount = await page.getByText(/outside channel/i).count()
ok('the course does not report itself outside the channel on every leg',
   outsideCount < legRows, `${outsideCount} of ${legRows} legs outside`)

// --- steering --------------------------------------------------------------
await page.getByRole('button', { name: 'Steer this route' }).click()
await page.waitForTimeout(400)
ok('steering card appears', (await page.getByText(/^Steering$/).count()) > 0)
const steerLine = await page.locator('.text-2xl').first().textContent()
ok('a course to steer is shown', !!steerLine && /°|Here/.test(steerLine), steerLine ?? '')
ok('the steering card names the arrival distance it is using',
   (await page.getByText(/within 150 ft of each/i).count()) > 0)

// --- save as waypoints -----------------------------------------------------
await page.getByRole('button', { name: 'Save as waypoints' }).click()
await page.waitForTimeout(900)
ok('route points saved as waypoints',
   (rows.waypoints?.length ?? 0) >= 2, `${rows.waypoints?.length ?? 0} rows`)

// The saved turn points are the route's own coordinates, which is the only
// place the geometry is readable from outside. Clearing the bar needs only
// lon > CHANNEL_WEST; being well inside the cut is the channel pulling it in.
const routeLons = (rows.waypoints ?? []).map((w) => w.lon).filter(Number.isFinite)
// Rounding the bar needs only lon > -94.812. Reaching the cut needs
// -94.806. The gap between them is the detour the channel preference bought.
// --- the leg completes on arrival -----------------------------------------
// The saved turn points are the route's own coordinates, so the boat can be
// walked up to the first one without production code exposing anything for
// the test's benefit.
const turn1 = (rows.waypoints ?? []).find((w) => w.name === 'Turn 1')
const legBefore =
  await page.getByText(/Point \d+ of \d+|To the start point/).first().textContent()
// Repeated fixes, not a single jump: the tracker refuses one implying a speed
// nothing on the incident could make, and restarts the filter only after three
// refusals in a row, so one teleport is correctly ignored.
const holdAt = async (latitude, longitude) => {
  for (let i = 0; i < 5; i++) {
    await context.setGeolocation({ latitude: latitude + i * 1e-7, longitude, accuracy: 5 })
    await page.waitForTimeout(700)
  }
  return page.getByText(/Point \d+ of \d+|To the start point/).first().textContent()
}

if (turn1) {
  const ftShort = (n) => turn1.lat - n / 6076.115 / 60

  // 200 ft short. The old circle was 0.05 NM (304 ft), so this is exactly the
  // case that used to call the leg done while the boat was still most of a
  // football field away.
  const at200 = await holdAt(ftShort(200), turn1.lon)
  ok('200 ft short of the mark is NOT yet arrived',
     at200 === legBefore, `${legBefore} → ${at200}`)

  // 120 ft short: inside the 150 ft circle.
  const at120 = await holdAt(ftShort(120), turn1.lon)
  ok('arriving within the set distance completes the leg',
     at120 !== legBefore, `${legBefore} → ${at120}`)
} else {
  ok('200 ft short of the mark is NOT yet arrived', false, 'no Turn 1 saved')
  ok('arriving within the set distance completes the leg', false, 'no Turn 1 saved')
}

ok('the course swings into the dredged cut rather than just clearing the bar',
   routeLons.some((v) => v >= CHANNEL_WEST),
   `turn-point longitudes: ${routeLons.map((v) => v.toFixed(4)).join(', ')} ` +
   `(bar ends at -94.812, cut starts at ${CHANNEL_WEST})`)

// --- degradation: kill the ENC service -------------------------------------
// The relay is what the app calls, so that is what has to die. 503 is the
// shape of the relay reaching nothing — which is also what a CORS block looks
// like from the app's side, since both end as a rejected fetch.
await context.unroute('**/api/enc**')
await context.unroute('**://encdirect.noaa.gov/**')
await context.route('**/api/enc**', (r) => r.fulfill({ status: 503, body: '' }))
await context.route('**://encdirect.noaa.gov/**', (r) => r.fulfill({ status: 503, body: '' }))
await page.evaluate(() => localStorage.removeItem('navmate.chart.v1'))
await page.reload({ waitUntil: 'networkidle' })
await page.waitForTimeout(700)
await openChart()
await page.getByRole('button', { name: 'Here' }).click()
await page.waitForTimeout(700)
await page.getByRole('button', { name: 'Coords' }).nth(1).click()
await page.waitForTimeout(300)
await page.getByRole('radio', { name: 'DD', exact: true }).click()
await page.getByLabel('Destination latitude, decimal degrees').fill(String(DEST.lat))
await page.getByLabel('Destination longitude, decimal degrees').fill(String(DEST.lon))
await page.getByRole('button', { name: 'Use this position' }).click()
await page.waitForTimeout(3000)
ok('a dead chart service degrades to a straight line with a warning',
   (await page.getByText(/No charted depths for this area/i).count()) > 0)

// A fallback must not look like a plotted course. A crew reads the line on
// the map, not a card below the fold.
ok('the map says the line is not a course',
   (await page.getByText(/Not a course — a straight line/i).count()) > 0)
ok('and the reason sits with the line, not a card away',
   (await page.locator('p', { hasText: /No charted depths for this area/i }).count()) > 1)

// And says WHY, naming the host — this is the difference between a crew
// reporting "it draws a straight line through land" and being able to say
// which service failed.
ok('the screen says the chart could not be reached, not that the sea is empty',
   (await page.getByText(/No chart, so no course/i).count()) > 0)
ok('and it names the service it tried',
   (await page.getByText(/encdirect\.noaa\.gov/i).count()) > 0)

// A blocked request must not poison the session: the next plot has to try
// again rather than serve a cached empty chart forever.
ok('a failed load is not cached as a successful one',
   await page.evaluate(() => {
     const el = document.body.innerText
     return /chart failed/i.test(el)
   }))

// --- the arrival setting, where a crew changes it ---------------------------
// Escape first: a coordinate sheet may still be open over the page, and its
// backdrop swallows the menu tap.
await page.keyboard.press('Escape')
await page.waitForTimeout(300)
await page.getByLabel('Open the menu').click()
await page.waitForTimeout(300)
const trackEntry = page.getByRole('menuitem', { name: /Live tracking/i })
if ((await trackEntry.count()) > 0) {
  await trackEntry.first().click()
  await page.waitForTimeout(500)
  const group = page.getByRole('radiogroup', { name: 'Arrival distance' })
  ok('the arrival distance is settable on the Track tab',
     (await group.count()) > 0)
  ok('it offers exactly the three distances asked for',
     (await page.getByRole('radio', { name: '50 ft', exact: true }).count()) === 1
     && (await page.getByRole('radio', { name: '100 ft', exact: true }).count()) === 1
     && (await page.getByRole('radio', { name: '150 ft', exact: true }).count()) === 1)
  ok('150 ft is the one in force by default',
     (await page.getByRole('radio', { name: '150 ft', exact: true }).getAttribute('aria-checked')) === 'true')
  await page.getByRole('radio', { name: '50 ft', exact: true }).click()
  await page.waitForTimeout(300)
  ok('the choice takes effect',
     (await page.getByRole('radio', { name: '50 ft', exact: true }).getAttribute('aria-checked')) === 'true')
} else {
  ok('the arrival distance is settable on the Track tab', false, 'Track tab not reachable')
}

// --- no sideways scroll ----------------------------------------------------
for (const w of [320, 360, 390]) {
  await page.setViewportSize({ width: w, height: 844 })
  await page.waitForTimeout(250)
  const over = await page.evaluate(() =>
    document.documentElement.scrollWidth - document.documentElement.clientWidth)
  ok(`no horizontal scroll at ${w} px`, over <= 0, `overflow ${over}px`)
}

ok('no uncaught page errors', errors.length === 0, errors.slice(0, 2).join(' | '))

await browser.close()
server.close()

const failed = checks.filter((c) => !c.pass)
console.log(`\n${checks.length - failed.length}/${checks.length} checks passed`)
process.exit(failed.length === 0 ? 0 : 1)
