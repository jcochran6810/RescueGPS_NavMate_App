/**
 * Headless drive of the production build: what a crew says about its search
 * ("Searched, nothing found", "Found") on an assignment and a river segment,
 * out of signal and back, at phone, tablet and desk size.
 *
 * The server is a small stand-in inside this script: it answers the reads the
 * incident screen makes and keeps every row it is sent, so the drive can say
 * what would have reached command. Service workers are blocked, as in the
 * other drives. The build it drives has a local address in place of the
 * database's, and every other address is refused.
 *
 *   VITE_SUPABASE_URL=http://127.0.0.1:54997 VITE_SUPABASE_PUBLISHABLE_KEY=stand-in npm run build
 *   node scripts/drive-search-report.mjs [folder for screenshots]
 *
 * DIST: another folder with that build. Build again without the two settings
 * before the files are used for anything else.
 */
const { chromium } = await import('playwright').catch(
  () => import('/opt/node22/lib/node_modules/playwright/index.mjs'),
)
import { createServer } from 'node:http'
import { readFile, stat } from 'node:fs/promises'
import { join, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
const DIST = process.env.DIST ?? fileURLToPath(new URL('../dist', import.meta.url))
/** The database's address in the build. Nothing listens there: the drive answers. */
const DB = 'http://127.0.0.1:54997'
const SHOTS = process.argv[2] ?? null
const TYPES = { '.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.svg':'image/svg+xml','.webmanifest':'application/manifest+json' }
const server = createServer(async (req,res)=>{ let p=join(DIST,decodeURIComponent(req.url.split('?')[0]))
  try{ if((await stat(p)).isDirectory()) p=join(p,'index.html') }catch{ if(!extname(p)) p=join(DIST,'index.html') }
  try{ const b=await readFile(p); res.writeHead(200,{'Content-Type':TYPES[extname(p)]??'application/octet-stream'}); res.end(b) }catch{ res.writeHead(404); res.end('no') } })
await new Promise(r=>server.listen(0,r))
const BASE=`http://127.0.0.1:${server.address().port}`
const checks=[]; const ok=(n,p,d='')=>{checks.push(p);console.log(`${p?'PASS':'FAIL'}  ${n}${d?'  '+d:''}`)}

const UID='11111111-1111-4111-8111-111111111111', INC='22222222-2222-4222-8222-222222222222', UNIT='33333333-3333-4333-8333-333333333333'
const poly=(x)=>({type:'Polygon',coordinates:[[[-94.8+x,29.30],[-94.78+x,29.30],[-94.78+x,29.32],[-94.8+x,29.32],[-94.8+x,29.30]]]})
const now=new Date().toISOString()
const task=(id,title,x,over={})=>({id,incident_id:INC,asset_id:UNIT,assigned_user_id:UID,created_by:null,title,instructions:null,segment_geom:poly(x),pattern_type:null,track_spacing_m:null,target_speed_kts:null,priority:'normal',status:'assigned',created_at:now,updated_at:now,...over})
const T1='44444444-4444-4444-8444-444444444441', T2='44444444-4444-4444-8444-444444444442', S1='55555555-5555-4555-8555-555555555551'
const tables=()=>({
  incidents:[{id:INC,client_id:INC,incident_number:'T-1',incident_name:'Drive test',incident_type:'piw',status:'active',team_id:null,created_by:UID,created_at:now,updated_at:now,lkp_lat:29.31,lkp_lng:-94.79,lkp_time:now,lkp_source:'observed'}],
  field_assignments:[task(T1,'Jetty to channel marker 5',0,{priority:'high',instructions:'Stay north of the marker.'}),task(T2,'East flats',0.03)],
  search_areas:[{id:S1,incident_id:INC,name:'R2',area_type:'river',polygon:poly(0.06),coordinates:null,status:'pending',priority:null,segment_number:2,along_start_m:800,along_end_m:1600,poc:0.23,pod:null,source:'narrow_water',searched_at:null,searched_by:null,deleted_at:null}],
  profiles:[{id:UID,full_name:'Drive Test',call_sign:'Boat 3',role:'field'}],
})

const browser = await chromium.launch()
for (const [name,width,height] of [['phone',390,844],['tablet',820,1180],['desktop',1440,900]]) {
  console.log(`\n${name} ${width}x${height}`)
  const db=tables(); const got=[]
  const context = await browser.newContext({ viewport:{width,height}, serviceWorkers:'block', permissions:['geolocation'], geolocation:{latitude:29.311,longitude:-94.791,accuracy:5} })
  await context.routeWebSocket('**/*', (ws) => ws.close())
  await context.route('**/*', async (route) => {
    const url=new URL(route.request().url())
    if (url.origin===BASE) return route.continue()
    if (url.origin!==DB) return route.abort()
    const cors={'access-control-allow-origin':'*','access-control-allow-headers':'*','access-control-allow-methods':'*'}
    const method=route.request().method(); const table=url.pathname.split('/').pop()
    const json=(b,s=200)=>route.fulfill({status:s,headers:{...cors,'content-type':'application/json'},body:JSON.stringify(b)})
    if (method==='OPTIONS') return route.fulfill({status:204,headers:cors})
    if (url.pathname.startsWith('/auth/')) return json({id:UID,email:'drive@example.test',aud:'authenticated'})
    if (url.pathname.includes('/rpc/')) return json(table==='integ_register_unit'?UNIT:table==='navmate_join_incident'?'joined':[])
    if (!url.pathname.startsWith('/rest/')) return route.abort()
    if (method==='GET') { const rows=(db[table]??[]).filter(r=>{const m=/^eq\.(.*)$/.exec(url.searchParams.get('id')??'');return !m||r.id===m[1]})
      return json((route.request().headers().accept??'').includes('pgrst.object')?(rows[0]??null):rows) }
    const body=route.request().postDataJSON(); got.push({table,method,body})
    if (method==='PATCH') { const hit=(db[table]??[]).filter(r=>url.search.includes(r.id)); hit.forEach(r=>Object.assign(r,body)); return json(hit) }
    return json([],201)
  })
  const page = await context.newPage()
  const errors=[]; page.on('pageerror',e=>errors.push(String(e)))
  await page.addInitScript(([uid,inc])=>{ const s=Math.floor(Date.now()/1000)
    localStorage.setItem('sb-127-auth-token', JSON.stringify({access_token:'stub',token_type:'bearer',expires_in:3600,expires_at:s+3600,refresh_token:'stub',user:{id:uid,email:'drive@example.test',aud:'authenticated'}}))
    window.__inc=inc },[UID,INC])
  await page.goto(BASE,{waitUntil:'domcontentloaded'}); await page.waitForTimeout(1500)
  await page.getByLabel('Open the menu').click(); await page.waitForTimeout(250)
  await page.getByRole('menuitem',{name:/Incident/i}).first().click(); await page.waitForTimeout(800)
  if (await page.getByText('Search assignments').count()===0) {
    // Not on the incident yet: open it from the list.
    await page.getByText('Drive test').first().click().catch(()=>{}); await page.waitForTimeout(500)
    const open=page.getByRole('button',{name:/^(Open|Work this|Resume|Use this|Make active|Switch)/i}).first()
    if (await open.count()) await open.click(); await page.waitForTimeout(1000)
  }
  const card=(t)=>page.locator('li',{hasText:t}).first()
  const shot=async(n)=>{ if(SHOTS) await page.screenshot({path:join(SHOTS,`nav-${name}-${n}.png`)}) }
  ok('the assignment is listed', await card('Jetty to channel marker 5').count()>0)
  await card('Jetty to channel marker 5').scrollIntoViewIfNeeded(); await shot('1-assignments')
  // Out of signal: searching, then nothing found, 75 %, tired.
  await context.setOffline(true)
  await card('Jetty to channel marker 5').getByRole('button',{name:'Searching'}).click(); await page.waitForTimeout(300)
  let taps=0; const tap=async(l)=>{ taps+=1; await l.click() }
  await tap(card('Jetty to channel marker 5').getByRole('button',{name:'Searched, nothing found'}))
  await page.waitForTimeout(200); await shot('2-form')
  const small=await page.locator('li',{hasText:'Jetty to channel marker 5'}).first().locator('button').evaluateAll(bs=>bs.map(b=>[b.textContent,Math.round(b.getBoundingClientRect().height)]).filter(([,h])=>h<44))
  ok('every button is at least 44 px high', small.length===0, JSON.stringify(small))
  const send=await page.getByRole('button',{name:/Send to command|Choose how much/}).boundingBox()
  ok('Send is on screen without scrolling', !!send&&send.y+send.height<height-90, `bottom at ${Math.round(send?.y+send?.height)} of ${height}`)
  await tap(page.getByRole('button',{name:'75%'}))
  await tap(page.getByLabel('The crew was very tired'))
  await tap(page.getByRole('button',{name:'Send to command'})); await page.waitForTimeout(500)
  const reports=page.locator('text=Your search reports').locator('xpath=ancestor::div[1]')
  await reports.scrollIntoViewIfNeeded(); await shot('3-no-signal')
  ok('out of signal it says it is on the phone', /No signal\. Kept on this phone/.test(await reports.innerText()), `(${taps} taps)`)
  ok('nothing was sent', !got.some(g=>g.table==='search_efforts'))
  await context.setOffline(false); await page.waitForTimeout(2500)
  await reports.scrollIntoViewIfNeeded(); await shot('4-received')
  ok('back in signal it says command received it', /Command received it at/.test(await reports.innerText()))
  const efforts=got.filter(g=>g.table==='search_efforts')
  ok('one search was filed, 75 % and very tired', efforts.length===1&&efforts[0].body.percent_completed===75&&efforts[0].body.details.crew_very_tired===true, `${efforts.length}`)
  ok('the task is reported', got.some(g=>g.table==='field_assignments'&&g.body.status==='negative'))
  // Found, on the other task: two taps.
  await card('East flats').getByRole('button',{name:'Found',exact:true}).click(); await page.waitForTimeout(200); await shot('5-found')
  await page.getByRole('button',{name:'Send to command'}).click(); await page.waitForTimeout(1500)
  const f=got.findLast(g=>g.table==='field_events')
  ok('found goes as critical with the position', f?.body.event_type==='subject_found'&&f.body.severity==='critical'&&Math.abs(f.body.lat-29.311)<1e-6, JSON.stringify([f?.body.lat,f?.body.lng]))
  // A river segment: the search before the mark.
  await card('R2').getByRole('button',{name:'Searched, nothing found'}).click()
  await page.getByRole('button',{name:'All of it'}).click(); await page.getByRole('button',{name:'Send to command'}).click(); await page.waitForTimeout(1500)
  await card('R2').scrollIntoViewIfNeeded(); await shot('6-segment')
  const order=got.map((g,i)=>[g.table,i,g.body]); const seg=order.findLast(([t,,b])=>t==='search_efforts'&&b.kind==='river_segment'); const mark=order.findLast(([t])=>t==='search_areas')
  ok('the segment search is filed before its mark', !!seg&&!!mark&&seg[1]<mark[1]&&mark[2].status==='negative')
  ok('no sideways scrolling', await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1))
  ok('no uncaught page errors', errors.length===0, errors.slice(0,2).join(' | '))
  await context.close()
}
await browser.close(); server.close()
const pass=checks.filter(Boolean).length
console.log(`\n${pass}/${checks.length} checks passed`)
process.exit(pass===checks.length?0:1)
