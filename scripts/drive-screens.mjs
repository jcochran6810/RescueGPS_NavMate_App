/**
 * Headless drive of the production build: what only a browser can show. Every
 * control is big enough for a gloved thumb, a phone held sideways still shows
 * the map, and the questions that stop a slip are asked.
 *
 * Nothing leaves this machine. Build against a stand-in first:
 *   VITE_SUPABASE_URL=http://127.0.0.1:4999 VITE_SUPABASE_PUBLISHABLE_KEY=local \
 *   VITE_PUBLIC_ORIGIN=http://127.0.0.1:4999 npm run build && node scripts/drive-screens.mjs [dist] [folder for pictures]
 */
const { chromium } = await import('playwright').catch(
  () => import('/opt/node22/lib/node_modules/playwright/index.mjs'),
)
import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { join, extname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const DIST = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL('../dist', import.meta.url))
const PICTURES = process.argv[3]
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json' }
const server = createServer(async (req, res) => {
  if (/^\/(_vercel|api)\//.test(req.url)) { res.writeHead(404); return res.end('no') }
  let p = join(DIST, decodeURIComponent(req.url.split('?')[0]))
  try { if ((await stat(p)).isDirectory()) p = join(p, 'index.html') } catch { p = join(DIST, 'index.html') }
  try { const b = await readFile(p); res.writeHead(200, { 'Content-Type': TYPES[extname(p)] ?? 'application/octet-stream' }); res.end(b) } catch { res.writeHead(404); res.end('no') }
})
await new Promise((r) => server.listen(0, '127.0.0.1', r))
const BASE = `http://127.0.0.1:${server.address().port}`

const checks = []
const ok = (name, pass, detail = '') => { checks.push(pass); console.log(`${pass ? 'PASS' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`) }

// --- the stand-in for the database -------------------------------------------
const ME = '11111111-1111-4111-8111-111111111111'
const TEAM = '22222222-2222-4222-8222-222222222222'
const TEAM2 = '33333333-3333-4333-8333-333333333333'
const INC = '44444444-4444-4444-8444-444444444444'
const OTHER = '77777777-7777-4777-8777-777777777777'
const ago = (min) => new Date(Date.now() - min * 60_000).toISOString()
const world = () => ({
  teams: [TEAM, TEAM2].map((id, i) => ({ id, name: ['Harbour crew', 'Night crew'][i], join_code: `CODE0${i}`, created_by: ME, created_at: ago(9000 - i) })),
  team_members: [TEAM, TEAM2].map((team_id) => ({ team_id, user_id: ME, role: 'owner', joined_at: ago(9000) })),
  incidents: [{
    id: INC, client_id: INC, team_id: TEAM, incident_number: 'NM-1', incident_type: 'person_overboard', incident_name: 'Drill', urgency_level: 'high',
    status: 'active', lkp_lat: 29.5, lkp_lng: -94.8, lkp_time: ago(240), lkp_source: 'witness', incident_time: ago(1500), time_last_alive: null, summary: '',
    outcome: null, outcome_time: null, ended_at: null, created_by: ME, current_ic_id: ME, created_at: ago(200), updated_at: ago(200),
  }],
  victims: [],
  sar_records: [{
    id: '55555555-5555-4555-8555-555555555555', client_id: '55555555-5555-4555-8555-555555555555', user_id: ME, team_id: TEAM, incident_id: INC, kind: 'environment',
    lat: null, lon: null, recorded_at: ago(30), note: '', created_at: ago(30), updated_at: ago(30),
    payload: { water_temp_c: 8, wind_from_deg: 0, wind_kts: 10, current_toward_deg: 90, current_kts: 1 },
  }],
  waypoints: ['Pier', 'Buoy 4'].map((name, i) => ({
    id: `66666666-6666-4666-8666-66666666666${i}`, client_id: `66666666-6666-4666-8666-66666666666${i}`, user_id: ME, team_id: TEAM, incident_id: null, name, note: '',
    lat: 29.51 + i / 100, lon: -94.81, photos: [], created_at: ago(90), updated_at: ago(90),
  })),
})

const browser = await chromium.launch({ args: ['--no-sandbox'] })
const refused = []

/** The app, signed in, on a phone of this size. `gps` false: the receiver never answers. */
async function open(size, { gps = true, offline = false, joined = false, more = () => {}, rpc = {} } = {}) {
  const db = world()
  more(db)
  if (joined) Object.assign(db.incidents[0], { team_id: null, created_by: OTHER, current_ic_id: OTHER, client_id: 'command' })
  const sent = []
  const context = await browser.newContext({
    viewport: size, serviceWorkers: 'block', hasTouch: true,
    ...(gps ? { permissions: ['geolocation'], geolocation: { latitude: 29.5, longitude: -94.8, accuracy: 5 } } : {}),
  })
  await context.routeWebSocket(/./, (ws) => ws.close())
  await context.route((u) => u.hostname !== '127.0.0.1', (r) => { refused.push(new URL(r.request().url()).hostname); return r.abort() })
  await context.route((u) => u.port === '4999', async (r) => {
    const req = r.request()
    const url = new URL(req.url())
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'content-type': 'application/json' }
    if (req.method() === 'OPTIONS') return r.fulfill({ status: 200, headers })
    const [, , , table, fn] = url.pathname.split('/')
    if (url.pathname.startsWith('/storage/')) {
      if (req.method() === 'POST') return r.fulfill({ status: 200, headers, body: JSON.stringify({ signedURL: url.pathname.replace('/storage/v1', '') }) })
      if (url.pathname.includes('gone')) return r.fulfill({ status: 404, headers, body: '{}' })
      return r.fulfill({ status: 200, headers: { ...headers, 'content-type': 'image/png' }, body: await readFile(join(DIST, 'icon-512.png')) })
    }
    if (table === 'rpc' && rpc[fn]) return r.fulfill({ headers, ...rpc[fn](db, req.postDataJSON()) })
    if (table === 'rpc') return r.fulfill({ status: 200, headers, body: fn === 'navmate_team_profiles' ? '[]' : 'null' })
    if (url.pathname.startsWith('/auth/')) return r.fulfill({ status: 200, headers, body: JSON.stringify({ id: ME, aud: 'authenticated' }) })
    if (req.method() !== 'GET') {
      const body = req.postDataJSON()
      sent.push({ table, method: req.method(), body, url: url.search })
      const rows = Array.isArray(body) ? body : [body]
      if (req.method() === 'POST') (db[table] ??= []).push(...rows)
      return r.fulfill({ status: 200, headers, body: JSON.stringify(rows.map((x) => ({ id: url.searchParams.get('id')?.slice(3), ...x }))) })
    }
    const one = req.headers().accept?.includes('pgrst.object')
    const rows = db[table] ?? []
    return r.fulfill({ status: 200, headers, body: JSON.stringify(one ? (rows[0] ?? null) : rows) })
  })
  const page = await context.newPage()
  page.setDefaultTimeout(6000)
  page.on('pageerror', (e) => ok('no error on the page', false, String(e).slice(0, 200)))
  await page.addInitScript(({ me, team, blind, joined }) => {
    if (joined && !localStorage.getItem('navmate.incidents.v1')) localStorage.setItem('navmate.incidents.v1', JSON.stringify({ state: { cache: [joined], pending: [], failed: [], leaving: [], ownerId: me, currentIncidentId: joined.id, lastSearchId: joined.id }, version: 0 }))
    const now = Math.floor(Date.now() / 1000)
    localStorage.setItem('sb-127-auth-token', JSON.stringify({ access_token: 'stub', token_type: 'bearer', expires_in: 36000, expires_at: now + 36000, refresh_token: 'stub', user: { id: me, aud: 'authenticated' } }))
    localStorage.setItem('navmate.activeTeamId', team)
    // A receiver under a steel roof: it says so, at once.
    if (blind) navigator.geolocation.getCurrentPosition = (_ok, no) => no({ code: 2, message: 'no fix', PERMISSION_DENIED: 1, POSITION_UNAVAILABLE: 2, TIMEOUT: 3 })
  }, { me: ME, team: TEAM, blind: !gps, joined: joined ? db.incidents[0] : null })
  await page.goto(BASE, { waitUntil: 'networkidle' })
  if (offline) await context.setOffline(true)
  const go = async (label) => {
    await page.getByRole('button', { name: /open the menu/i }).click()
    await page.getByRole('menuitem', { name: label, exact: true }).click()
    await page.waitForTimeout(700)
  }
  const picture = (name) => (PICTURES ? page.screenshot({ path: join(PICTURES, `${name}.png`) }) : null)
  return { page, context, go, sent, picture }
}

const DESCRIBE = /Add (a |another )?(person|victim|description)|Describe|Go on with/i
const ONLY = process.argv[4]
/** A part of the drive that cannot go on is a failed check, not the end of the run. */
const part = (run) => run().catch((e) => ok('could not go on', false, String(e).split('\n').slice(0, 4).join(' ')))
const SCREENS = ['Home', 'Chart plotter', 'Compass', 'Live tracking', 'ETA to waypoint', 'Tides', 'Convert', 'Incident', 'Search datum', 'Search pattern', 'Clue log', 'Waypoints', 'Team', 'Data', 'Settings', 'Help / Contact']

/** Everything on this page a finger presses that is under 44 px, and anything that runs off its side. */
const measure = (page) => page.evaluate(() => {
  const small = []
  const seen = (el) => { const b = el.getBoundingClientRect(); return b.width > 1 && b.height > 1 && getComputedStyle(el).visibility !== 'hidden' ? b : null }
  for (const el of document.querySelectorAll('button, select, summary, a[role=button], input[type=file], label:has(input[type=checkbox])')) {
    const b = seen(el)
    if (b && !el.closest('.sr-only') && (b.width < 43.5 || b.height < 43.5)) small.push(`${(el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 24)} ${Math.round(b.width)}x${Math.round(b.height)}`)
  }
  const off = []
  for (const el of document.querySelectorAll('header *, main *, nav *')) {
    const b = seen(el)
    if (b && b.right > innerWidth + 1 && !el.closest('[data-ground], svg, .overflow-x-auto, .overflow-hidden')) off.push((el.textContent || el.tagName).trim().slice(0, 24))
  }
  for (const row of document.querySelectorAll('[role=radiogroup]')) {
    const b = seen(row), last = seen(row.lastElementChild)
    if (b && last && last.right > b.right + 1) off.push(`${row.getAttribute('aria-label')} out of its box`)
  }
  return { small: [...new Set(small)], off: [...new Set(off)].slice(0, 4), wide: document.documentElement.scrollWidth > innerWidth + 1 }
})

for (const [width, height] of [[390, 844], [360, 640], [844, 390], [740, 360]].filter((s) => !ONLY || ONLY === s.join('x'))) {
  const size = `${width}x${height}`
  const { page, context, go, picture } = await open({ width, height })
  const small = [], off = []
  for (const name of SCREENS) {
    await go(name)
    await picture(`${size}-${name.replace(/\W+/g, '-')}`)
    const m = await measure(page)
    if (m.small.length) small.push(`${name}: ${m.small.slice(0, 5).join(', ')}${m.small.length > 5 ? ` and ${m.small.length - 5} more` : ''}`)
    if (m.off.length || m.wide) off.push(`${name}: ${m.off.join(', ')}`)
  }
  ok(`${size}: nothing to press is under 44 px, on ${SCREENS.length} screens`, small.length === 0, small.slice(0, 6).join(' | '))
  ok(`${size}: nothing runs off the side`, off.length === 0, off.join(' | '))

  // The last line of a page can be read above the bar, with every strip there is.
  await go('Incident')
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight))
  await page.waitForTimeout(300)
  const end = await page.evaluate(() => {
    const bar = document.querySelector('nav[aria-label=Sections]').parentElement.parentElement.getBoundingClientRect()
    const last = document.querySelector('main').lastElementChild.getBoundingClientRect()
    return { last: Math.round(last.bottom), bar: Math.round(bar.top) }
  })
  ok(`${size}: the end of the page is above the bar`, end.last <= end.bar, `${end.last} against ${end.bar}`)
  const clear = await page.evaluate(() => {
    const strip = [...document.querySelectorAll('[role=status]')].find((x) => /Water /.test(x.textContent))
    const circle = document.querySelector('button[aria-label="Stamp my position"] span').getBoundingClientRect()
    if (!strip) return null
    let under = 0
    for (const s of strip.querySelectorAll('span')) {
      const range = document.createRange(); range.selectNodeContents(s)
      for (const b of range.getClientRects()) if (b.right > circle.left && b.left < circle.right && b.bottom > circle.top && b.top < circle.bottom) under++
    }
    return { under, words: strip.textContent }
  })
  ok(`${size}: the survival clock is not under the Stamp button`, clear !== null && clear.under === 0, clear ? clear.words : 'no clock')

  if (height < 480) {
    const bars = await page.evaluate(() => ({
      top: Math.round(document.querySelector('header').getBoundingClientRect().bottom),
      bottom: Math.round(document.querySelector('nav[aria-label=Sections]').parentElement.parentElement.getBoundingClientRect().top),
    }))
    ok('sideways: the bars leave six tenths of the screen, survival clock included', bars.bottom - bars.top >= height * 0.6, `${bars.bottom - bars.top} of ${height} px`)
    for (const name of ['Live tracking', 'Search pattern']) {
      await go(name)
      const map = await page.evaluate(() => {
        const g = document.querySelector('[data-ground]')
        if (!g) return null
        const b = g.parentElement.parentElement.getBoundingClientRect()
        return { h: Math.round(b.height), right: Math.round(document.documentElement.clientWidth - b.right) }
      })
      ok(`sideways, ${name}: the whole map fits between the bars, with room beside it to scroll`, map !== null && map.h <= bars.bottom - bars.top && map.right >= 48, map ? `${map.h} high, ${map.right} px beside it` : 'no map')
    }
    await page.evaluate(() => document.querySelector('[data-ground]')?.scrollIntoView({ block: 'center' }))
    await picture(`${size}-map`)
  }
  await context.close()
}

// --- the narrowest phone with the most to say in its top bar -------------------
await part(async () => {
  const { page, context, go, picture } = await open({ width: 360, height: 640 }, { offline: true })
  await page.evaluate(() => window.dispatchEvent(new Event('offline')))
  await go('Clue log')
  await page.getByRole('button', { name: /Log clue/ }).click()
  await page.waitForTimeout(3600)
  await picture('360-offline')
  const m = await measure(page)
  ok('360 px, out of signal with work waiting: the top bar fits', m.off.length === 0 && !m.wide, m.off.join(', '))
  // Degrees, minutes and seconds: three boxes and the hemisphere.
  await go('Search datum')
  const update = page.getByRole('button', { name: 'Update LKP' })
  if (await update.count()) await update.click()
  await page.getByRole('radio', { name: 'DMS' }).first().click()
  await page.waitForTimeout(400)
  const row = await page.evaluate(() => ['degrees', 'minutes', 'seconds'].map((n) => Math.round(document.querySelector(`input[aria-label$="longitude, ${n}"]`)?.getBoundingClientRect().width ?? 0)))
  const tight = await page.evaluate(() => [...document.querySelectorAll('input[aria-label*="tude, "]')].filter((i) => i.getBoundingClientRect().right > innerWidth || i.scrollWidth > i.clientWidth + 1).map((i) => `${i.getAttribute('aria-label')} ${i.value} ${i.scrollWidth}/${i.clientWidth}`))
  ok('360 px, DMS: each box has room for its number', tight.length === 0 && Math.min(...row) >= 48, [row.join(' '), ...tight].join(', '))
  await picture('360-dms')
  await context.close()
})

// --- the questions that stop a slip --------------------------------------------
await part(async () => {
  const { page, context, go, sent, picture } = await open({ width: 390, height: 844 })
  let answer = false
  const asked = []
  page.on('dialog', (d) => { asked.push(d.message()); return answer ? d.accept() : d.dismiss() })

  await go('Incident')
  await page.getByRole('button', { name: 'Close incident' }).click()
  ok('closing a search starts on no answer', (await page.getByLabel('Close incident as').inputValue()) === '', await page.getByLabel('Close incident as').inputValue())
  await page.getByRole('button', { name: /^(Keep searching|Cancel)$/ }).first().click()

  asked.length = 0
  await page.getByLabel('Active team').selectOption('')
  await page.waitForTimeout(400)
  ok('changing the team off the search is asked first, and "no" changes nothing', asked.length === 1 && (await page.getByLabel('Active team').inputValue()) === TEAM, asked[0] ?? 'not asked')
  answer = true

  // A description half typed, then the phone's back button.
  await go('Incident')
  await page.getByRole('button', { name: DESCRIBE }).first().click()
  await page.getByRole('dialog').getByRole('textbox').first().fill('Red jacket man')
  await page.goBack()
  await page.waitForTimeout(400)
  await page.getByRole('button', { name: DESCRIBE }).first().click()
  ok('a description half typed survives the back button', (await page.getByRole('dialog').getByRole('textbox').first().inputValue()) === 'Red jacket man')
  await page.goBack()
  ok('nothing was written for any of it', sent.filter((s) => ['incidents', 'victims'].includes(s.table)).length === 0, sent.map((s) => s.table).join(' '))
  await picture('questions')
  await context.close()
})

await part(async () => {
  const { page, context, go } = await open({ width: 390, height: 844 }, { joined: true })
  const asked = []
  page.on('dialog', (d) => { asked.push(d.message()); return d.dismiss() })
  await go('Incident')
  await page.getByRole('button', { name: /^Leave( search)?$/ }).click()
  await page.waitForTimeout(600)
  ok('leaving a search is asked first, and "no" stays on it', asked.length === 1 && (await page.getByRole('button', { name: /^Leave( search)?$/ }).count()) === 1, asked[0] ?? 'not asked')
  await context.close()
})

// --- a clue with no GPS ----------------------------------------------------------
await part(async () => {
  const { page, context, go, sent, picture } = await open({ width: 390, height: 844 }, { gps: false })
  page.on('dialog', (d) => d.accept())
  await go('Clue log')
  await page.getByLabel('Clue description').fill('Cooler lid')
  await page.getByRole('button', { name: /Log clue/ }).click()
  await page.waitForTimeout(900)
  const boxes = page.locator('li').getByLabel(/latitude, degrees/)
  ok('a clue with no GPS asks where it was found', (await page.getByText(/Cooler lid/).count()) > 0 && (await boxes.count()) === 1)
  await picture('clue-no-gps')
  if ((await boxes.count()) === 1) {
    const fill = (name, v) => page.locator('li').getByLabel(name).fill(v)
    await fill(/latitude, degrees/, '29'); await fill(/latitude, minutes/, '30.000')
    await fill(/longitude, degrees/, '94'); await fill(/longitude, minutes/, '48.000')
    await page.locator('li').getByRole('radio', { name: 'N', exact: true }).click()
    await page.locator('li').getByRole('radio', { name: 'W', exact: true }).click()
    await page.getByRole('button', { name: 'Save position' }).click()
    await page.waitForTimeout(700)
    const last = sent.filter((s) => s.table === 'sar_records').at(-1)?.body
    ok('and sends it as an estimate', Math.abs(last?.lat - 29.5) < 1e-6 && Math.abs(last?.lon + 94.8) < 1e-6 && last?.payload?.position_source === 'typed', JSON.stringify(last))
    ok('and shows it the way the crew reads positions', (await page.getByText("29° 30.000' N").count()) > 0)
  } else ok('and sends it as an estimate', false, 'no way to give a position')
  await picture('clue-placed')
  await context.close()
})

// --- photos with their place and time, and files from other programs ------------
await part(async () => {
  const { page, context, go, picture } = await open({ width: 390, height: 844 }, {
    more: (db) => Object.assign(db.waypoints[0], { photos: ['me/pier.jpg', 'me/gone.jpg'], note: 'Red bag under the second pile' }),
  })
  await go('Waypoints')
  await page.waitForTimeout(500)
  const wait = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Save this photo of Pier with its place and time' }).first().click()
  const photo = await wait
  const bytes = await readFile(await photo.path())
  if (PICTURES) await photo.saveAs(join(PICTURES, 'photo.jpg'))
  const size = await page.evaluate(async (b64) => {
    const img = new Image(); img.src = `data:image/jpeg;base64,${b64}`; await img.decode()
    const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight
    const x = c.getContext('2d'); x.drawImage(img, 0, 0)
    const strip = x.getImageData(0, 512, c.width, c.height - 512).data
    let dark = 0
    for (let i = 0; i < strip.length; i += 4) if (strip[i] < 90) dark++
    return { w: c.width, h: c.height, dark }
  }, bytes.toString('base64'))
  ok('a photo is saved as a JPEG with words in a strip under it', bytes[0] === 0xff && bytes[1] === 0xd8 && /^navmate-photo-pier-.*\.jpg$/.test(photo.suggestedFilename()) && size.w === 512 && size.h > 560 && size.dark > 500, JSON.stringify(size))

  await go('Data')
  const all = page.waitForEvent('download')
  await page.getByRole('button', { name: 'All photos in one file' }).click()
  const file = await all
  const words = await readFile(await file.path(), 'utf8')
  ok('all photos go in one page, and the missing one is counted', /1 photo\. 1 more could not be fetched/.test(words) && /Pier, photo 1 of 2\. Position: 29° 30\.600/.test(words) && /data:image\/jpeg;base64,\/9j/.test(words), words.slice(words.indexOf('<p>'), words.indexOf('src=')).slice(0, 300))
  if (PICTURES) {
    await file.saveAs(join(PICTURES, 'photos.html'))
    const other = await context.newPage()
    await other.setContent(words); await other.screenshot({ path: join(PICTURES, 'photos-page.png'), fullPage: true }); await other.close()
  }

  const kml = '<?xml version="1.0" encoding="UTF-8"?><kml xmlns="http://www.opengis.net/kml/2.2" xmlns:gx="http://www.google.com/kml/ext/2.2"><Document><Folder>' +
    '<Placemark><name>Dock &amp; slip</name><description><![CDATA[<b>Gate</b> code at command]]></description><Point><coordinates>-94.7253,29.3412,0</coordinates></Point></Placemark>' +
    '<Placemark><name>Morning</name><gx:Track><when>2026-12-28T10:00:00Z</when><gx:coord>-94.1 29.1 3</gx:coord><gx:coord>-94.2 29.2 3</gx:coord></gx:Track></Placemark>' +
    '<Placemark><name>Box</name><Polygon><outerBoundaryIs><LinearRing><coordinates>-94.8,29.5 -94.7,29.5 -94.7,29.4 -94.8,29.5</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark></Folder></Document></kml>'
  await page.locator('input[type=file][accept*=kml]').setInputFiles({ name: 'incident.kml', mimeType: 'application/vnd.google-earth.kml+xml', buffer: Buffer.from(kml) })
  await page.waitForTimeout(800)
  const said = await page.locator('[role=status]', { hasText: 'incident.kml' }).innerText()
  ok('a KML file is read by a real browser', /Imported 1 waypoint, 1 track\./.test(said) && /1 area left out/.test(said), said.replace(/\n+/g, ' '))
  await go('Waypoints')
  ok('and its point is where the file says, longitude first', (await page.getByText('Dock & slip').count()) > 0 && (await page.getByText("29° 20.472' N").count()) > 0)
  await picture('kml')
  await context.close()
})

// --- a task for any crew ----------------------------------------------------------
await part(async () => {
  let ready = false
  const task = { id: '88888888-8888-4888-8888-888888888888', incident_id: INC, asset_id: null, assigned_user_id: null, created_by: OTHER, title: 'Check the north jetty', instructions: null, segment_geom: null, pattern_type: null, track_spacing_m: null, target_speed_kts: null, priority: 'high', status: 'assigned', created_at: ago(1), updated_at: ago(1) }
  const { page, context, go, picture } = await open({ width: 390, height: 844 }, {
    more: (db) => (db.field_assignments = [task]),
    rpc: {
      navmate_take_task: (db) => {
        if (!ready) return { status: 404, body: JSON.stringify({ code: 'PGRST202', message: 'Could not find the function' }) }
        Object.assign(db.field_assignments[0], { assigned_user_id: ME })
        return { status: 200, body: '"yours"' }
      },
    },
  })
  const got = page.getByRole('button', { name: 'Got it' })
  ok('a task for any crew is told', (await page.getByText('A task for any crew').count()) > 0)
  while (await got.count()) { await got.first().click(); await page.waitForTimeout(200) }
  await go('Incident')
  const take = page.getByRole('button', { name: 'Take this task' })
  await take.click()
  await page.waitForTimeout(500)
  ok('before the database can do it, the crew is told to use the radio', (await page.getByText(/Tell them by radio that you take it/).count()) > 0 && (await take.count()) === 1)
  await picture('task-open')
  ready = true
  await take.click()
  await page.waitForTimeout(700)
  ok('and once it can, the task is theirs, with its buttons', (await take.count()) === 0 && (await page.getByRole('button', { name: 'En route' }).count()) > 0)
  await picture('task-taken')
  await context.close()
})

/** 40 minutes ahead, on the start screen. */
async function stillToCome(page, start) {
  await start.getByRole('button', { name: 'Set a time' }).click()
  const ahead = new Date(Date.now() + 40 * 60_000)
  const clock = page.getByRole('dialog').last()
  await clock.getByLabel('Time', { exact: true }).fill(ahead.toTimeString().slice(0, 5))
  // Close to midnight that is tomorrow, and the box holds a time long past today.
  const late = ahead.getDate() !== new Date().getDate()
  if (late) { await clock.getByRole('radio', { name: 'Another day' }).click(); await clock.getByLabel('Date').fill(`${ahead.getFullYear()}-${String(ahead.getMonth() + 1).padStart(2, '0')}-${String(ahead.getDate()).padStart(2, '0')}`) }
  await clock.getByRole('button', { name: 'Use this time' }).click()
}

// A time that has not come yet: asked about, on the start screen and in every later answer.
await part(async () => {
  const { page, context, picture } = await open({ width: 390, height: 844 }, { more: (db) => { db.incidents = [] } })
  await page.getByRole('button', { name: /Start a search/ }).first().click()
  const start = page.getByRole('dialog', { name: 'Start a search' })
  await start.getByRole('button', { name: 'Person in the water', exact: true }).click()
  await start.getByRole('button', { name: 'Not known yet' }).click()
  await stillToCome(page, start)
  const asked = start.getByText(/Did you mean yesterday\?/)
  ok('a time still to come is asked about', (await asked.count()) === 1)
  await page.waitForTimeout(400)
  await picture('future-time')
  await start.getByRole('button', { name: 'Yesterday', exact: true }).click()
  ok('one press puts the day right', (await asked.count()) === 0 && (await start.getByText(/2[23] h.* ago/).count()) === 1)
  ok('and the search can start', await start.getByRole('button', { name: 'Start search', exact: true }).isEnabled())
  await context.close()
})

/** A teammate's search, opened 4 minutes ago and 1.2 nm from this phone. */
const teammates = () => ({
  id: OTHER, client_id: OTHER, team_id: TEAM, incident_number: 'NM-2', incident_type: 'missing_vessel', incident_name: '', urgency_level: null, status: 'active',
  lkp_lat: 29.52, lkp_lng: -94.8, lkp_time: ago(4), lkp_source: null, incident_time: null, time_last_alive: null, summary: '', outcome: null, outcome_time: null, ended_at: null,
  created_by: OTHER, current_ic_id: OTHER, created_at: ago(4), updated_at: ago(4),
})

// Two crews take the same call: the other search is said, on one line, and the button to start stays put.
await part(async () => {
  let world
  const { page, context, sent, picture } = await open({ width: 390, height: 664 }, { more: (db) => { db.incidents = []; world = db } })
  await page.getByRole('button', { name: /Start a search/ }).first().click()
  const start = page.getByRole('dialog', { name: 'Start a search' })
  await start.getByRole('button', { name: 'Boat missing or overdue', exact: true }).click()
  await start.getByRole('button', { name: /my GPS position/ }).click()
  await start.getByRole('button', { name: '10 min ago' }).click()
  await page.waitForTimeout(500)
  const button = start.getByRole('button', { name: 'Start search', exact: true })
  const before = await button.boundingBox()
  const line = page.getByRole('status', { name: 'Could be the same search' })
  ok('with no other search nothing is said', (await line.count()) === 0)
  const other = teammates()
  world.incidents.push(other)
  await line.waitFor({ timeout: 25_000 })
  const words = (await line.innerText()).replace(/\n+/g, ' ')
  ok('a teammate\'s search is said while the screen is open', /^A search for a missing or overdue boat was opened 4 min ago, 1\.2 nm from yours\. Open that one This is another one$/.test(words), words)
  const after = await button.boundingBox()
  ok('and Start is where it was, and can be pressed', after.y === before.y && after.height === before.height && (await button.isEnabled()))
  const over = await start.evaluate((d) => { const box = d.querySelector('[data-scroll]'); return box.scrollHeight - box.clientHeight })
  ok('and all of it fits on a short phone, with the question about the boat', over <= 0 && (await start.getByText('What kind of boat?').count()) === 1, `${over} px over`)
  await picture('similar')
  await page.waitForTimeout(400)
  await line.getByRole('button', { name: 'Open that one' }).click()
  await page.getByText('NM-2').first().waitFor()
  await page.getByRole('button', { name: 'Continue the search you started' }).click()
  await start.waitFor()
  ok('the other one opens, and nothing answered is lost', (await start.getByText('Boat missing or overdue', { exact: true }).count()) > 0 && (await start.getByText(/10 min ago/).count()) > 0 && (await button.count()) === 1)
  await page.waitForTimeout(500)
  await line.getByRole('button', { name: 'This is another one' }).click()
  await page.waitForTimeout(300)
  ok('"This is another one": not said again', (await line.count()) === 0)
  ok('and nothing was written for any of it', sent.filter((s) => s.table === 'incidents').length === 0)
  // The next one comes just as two thumbs come down: on the line that was not there a moment ago, and on Start.
  // The tap before was somewhere else: one on the same place would be held back as a double tap anyway.
  await start.getByRole('heading', { name: 'Start a search' }).click()
  await page.evaluate(() => {
    const press = (b) => { const r = b.getBoundingClientRect(); b.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1, clientX: r.x + r.width / 2, clientY: r.y + r.height / 2 })) }
    const see = new MutationObserver(() => {
      // The one on the start screen: the search behind it says the same.
      const line = document.querySelector('[role=dialog] [aria-label="Could be the same search"]')
      if (!line) return
      see.disconnect()
      setTimeout(() => {
        press([...line.querySelectorAll('button')].at(-1))
        press([...document.querySelectorAll('[role=dialog] button')].find((b) => b.textContent === 'Start search'))
      }, 80)
    })
    see.observe(document.body, { childList: true, subtree: true })
  })
  world.incidents.push({ ...other, id: TEAM2, client_id: TEAM2, incident_number: 'NM-3' })
  await start.waitFor({ state: 'detached', timeout: 25_000 }).catch(() => {})
  ok('a line that comes at that moment does not hold back Start', sent.filter((s) => s.table === 'incidents' && s.method === 'POST').length === 1)
  ok('and is not answered by a press that was not meant for it: it is said on the open search', (await line.count()) === 1, (await line.count()) ? (await line.innerText()).replace(/\n+/g, ' ') : '')
  await context.close()
})

// The most there can be to ask on a short phone, with the line under it: on land, a time still to come, and the kinds opened again.
await part(async () => {
  let world
  const { page, context, picture } = await open({ width: 390, height: 664 }, { more: (db) => { db.incidents = []; world = db } })
  const all = { type: 'Polygon', coordinates: [[[-96, 28], [-93, 28], [-93, 31], [-96, 31], [-96, 28]]] }
  await context.route(/\/api\/enc/, (route) => {
    const url = decodeURIComponent(route.request().url())
    return route.fulfill({ json: /layers/.test(url) ? { layers: [{ id: 1, name: 'Land_Area', geometryType: 'esriGeometryPolygon' }] } : { type: 'FeatureCollection', features: /\/1\/query/.test(url) ? [{ type: 'Feature', properties: {}, geometry: all }] : [] } })
  })
  await page.getByRole('button', { name: /Start a search/ }).first().click()
  const start = page.getByRole('dialog', { name: 'Start a search' })
  await start.getByRole('button', { name: /^Something else/ }).click()
  // Longer than a double tap: the next answers come up where this one was.
  await page.waitForTimeout(400)
  await start.getByRole('button', { name: /my GPS position/ }).click()
  await start.getByText(/looks like land/).waitFor({ timeout: 25_000 })
  await stillToCome(page, start)
  world.incidents.push(teammates())
  await page.getByRole('status', { name: 'Could be the same search' }).waitFor({ timeout: 25_000 })
  await start.getByRole('button', { name: 'Change: What is missing?' }).click()
  await page.waitForTimeout(500)
  await picture('most-to-ask')
  const shown = await Promise.all([/looks like land/, /Did you mean yesterday\?/, 'Debris or gear found', /^A search for .* from here/].map((words) => start.getByText(words).count()))
  const over = await start.evaluate((d) => { const box = d.querySelector('[data-scroll]'); return box.scrollHeight - box.clientHeight })
  ok('the most there can be to ask still fits a short phone, with the line', shown.every((n) => n === 1) && over <= 0, `${shown.join(' ')}, ${over} px over`)
  await context.close()
})

// A place in words, and then a position: the words were about the place before.
await part(async () => {
  const { page, context, go, sent } = await open({ width: 390, height: 844 }, { more: (db) => { db.incidents[0].details = { areaDescription: 'north jetty', positionKnown: true } } })
  await go('Search datum')
  const update = page.getByRole('button', { name: 'Update LKP' })
  await update.click()
  await page.getByLabel(/latitude, minutes/).first().fill('33.000')
  await page.getByRole('button', { name: 'Record LKP' }).click()
  await page.waitForTimeout(1200)
  const row = sent.filter((s) => s.table === 'incidents').at(-1)?.body
  ok('a new last known position goes without what was said about the one before', Math.abs(row?.lkp_lat - 29.55) < 1e-6 && row.details && !('areaDescription' in row.details) && !('positionKnown' in row.details), JSON.stringify(row))
  await context.close()

  const two = await open({ width: 390, height: 844 }, { more: (db) => { db.incidents = [] } })
  await two.page.getByRole('button', { name: /Start a search/ }).first().click()
  const start = two.page.getByRole('dialog', { name: 'Start a search' })
  const typed = two.page.getByRole('dialog', { name: /Type or paste it/ })
  await start.getByRole('button', { name: 'Person in the water', exact: true }).click()
  await start.getByRole('button', { name: 'Type or paste it' }).click()
  await typed.getByRole('textbox').first().fill('north jetty')
  await typed.getByRole('button', { name: 'Use these words only' }).click()
  await two.page.waitForTimeout(500)
  await start.getByRole('button', { name: 'Change' }).last().click()
  await two.page.waitForTimeout(500)
  await start.getByRole('button', { name: 'Type or paste it' }).click()
  await typed.getByLabel(/latitude, degrees/).fill('29'); await typed.getByLabel(/latitude, minutes/).fill('30.000')
  await typed.getByLabel(/longitude, degrees/).fill('94'); await typed.getByLabel(/longitude, minutes/).fill('48.000')
  await typed.getByRole('radio', { name: 'N', exact: true }).click()
  await typed.getByRole('radio', { name: 'W', exact: true }).click()
  ok('it says that the old words do not go along', (await typed.getByText(/"north jetty" were said before this position/).count()) === 1)
  await two.picture('old-words')
  await typed.getByRole('button', { name: 'Use this place' }).click()
  await two.page.waitForTimeout(500)
  ok('and they do not', (await start.getByText(/29\u00b0 30\.000' N/).count()) === 1 && (await start.getByText(/north jetty/).count()) === 0)
  await two.context.close()
})

ok('nothing left this machine', true, `${new Set(refused).size} other hosts refused: ${[...new Set(refused)].join(', ')}`)
await browser.close()
server.close()
console.log(`\n${checks.filter(Boolean).length}/${checks.length} checks passed`)
process.exit(checks.every(Boolean) ? 0 : 1)
