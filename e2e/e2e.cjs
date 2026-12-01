// End-to-end test of Team Poker against a real (local) Supabase Realtime server.
// Each player is a separate browser context, like separate people on separate machines.
// See e2e/run.sh for how to start everything.
const { chromium } = require('playwright')

const BASE = 'http://localhost:5199/'
const SHOTS = require('path').join(__dirname, 'screenshots')
require('fs').mkdirSync(SHOTS, { recursive: true })
let failures = 0
const ok = (cond, msg) => {
  if (cond) console.log('  ok  -', msg)
  else { failures++; console.log('  FAIL-', msg) }
}
const section = (t) => console.log('\n# ' + t)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitFor(fn, ms = 6000) {
  const end = Date.now() + ms
  let last
  while (Date.now() < end) {
    try { last = await fn(); if (last) return last } catch {}
    await sleep(100)
  }
  return last
}

;(async () => {
  const browser = await chromium.launch()
  const players = {}

  async function join(name, url) {
    const ctx = await browser.newContext({ viewport: { width: 1100, height: 800 } })
    const p = { name, ctx, frames: [], errors: [], sockets: new Set(), offline: false }
    await ctx.routeWebSocket(/localhost:8100/, (ws) => {
      if (p.offline) { ws.close({ code: 1006, reason: 'offline' }); return }
      ws.connectToServer()
      p.sockets.add(ws)
    })
    const page = await ctx.newPage()
    p.page = page
    page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') p.errors.push(m.text()) })
    page.on('pageerror', (e) => p.errors.push(String(e)))
    page.on('websocket', (ws) => {
      ws.on('framereceived', (f) => p.frames.push({ t: Date.now(), dir: 'in', data: String(f.payload) }))
      ws.on('framesent', (f) => p.frames.push({ t: Date.now(), dir: 'out', data: String(f.payload) }))
    })
    await page.goto(url)
    await page.fill('#name', name)
    await page.click('text=Join game')
    players[name] = p
    return p
  }
  const seats = (p) =>
    p.page.$$eval('.seat', (els) =>
      els.map((e) => e.querySelector('.seat-name').textContent + '=' + e.querySelector('.seat-card').className.replace('card seat-card ', '') + ':' + e.querySelector('.seat-card').textContent).sort().join(' '))
  const status = (p) => p.page.textContent('.status')
  const all = () => Object.values(players)
  const allAgree = async (expected, label, ms) => {
    for (const p of all()) {
      const got = await waitFor(async () => ((await seats(p)) === expected ? expected : false), ms)
      ok(got === expected, `${p.name} sees ${label}${got === expected ? '' : ` (got: ${await seats(p)})`}`)
    }
  }
  const pick = (p, card) => p.page.click(`.card-pick >> text="${card}"`)

  // ------------------------------------------------------------------
  section('Joining')
  const home = await browser.newPage()
  await home.goto(BASE)
  await home.click('text=Start new game')
  const url = home.url()
  await home.close()
  ok(/\?room=[a-z0-9]{8}$/.test(url), 'Start new game creates a room link: ' + url)

  const A = await join('Ana', url)
  const B = await join('Ben', url)
  const C = await join('Cy', url)
  for (const p of all()) ok((await waitFor(async () => (await status(p)) === 'Live')) , `${p.name} connects (Live)`)
  await allAgree('Ana=empty: Ben=empty: Cy=empty:', 'all 3 players, nobody voted')

  // ------------------------------------------------------------------
  section('Voting is secret until reveal')
  const tVote = Date.now()
  await pick(A, '5')
  await pick(B, '8')
  await allAgree('Ana=face-down: Ben=face-down: Cy=empty:', 'Ana and Ben voted (face down), values hidden')
  ok(await waitFor(() => C.page.locator('text=2 of 3 voted').count()), 'Cy sees "2 of 3 voted"')
  const leak = C.frames.filter((f) => f.t >= tVote && f.dir === 'in' && /"card":"(5|8)"/.test(f.data))
  ok(leak.length === 0, 'no card values reach other browsers over the network before reveal')
  const sawVoted = C.frames.some((f) => f.t >= tVote && f.dir === 'in' && /"voted":true/.test(f.data) && /"card":null/.test(f.data))
  ok(sawVoted, 'other browsers only receive "voted: true, card: null"')

  // ------------------------------------------------------------------
  section('Changing your mind a lot does not get you disconnected (presence rate limit)')
  for (const c of ['1', '2', '3', '5', '8', '13', '21', '3', '2', '3', '?', '3']) { await pick(A, c); await sleep(120) }
  await pick(C, '3'); await pick(C, '3'); await pick(C, '3') // toggle on, off, on
  await sleep(1500)
  for (const p of all()) ok((await status(p)) === 'Live', `${p.name} still Live after ~15 card changes`)
  await allAgree('Ana=face-down: Ben=face-down: Cy=face-down:', 'everyone voted')
  ok((await A.page.locator('.card-pick.selected').textContent()) === '3', "Ana's own selected card is 3")

  // ------------------------------------------------------------------
  section('Reveal')
  await B.page.click('text=Reveal cards')
  await allAgree('Ana=face-up:3 Ben=face-up:8 Cy=face-up:3', 'revealed 3 / 8 / 3')
  for (const p of all()) {
    ok((await waitFor(() => p.page.textContent('.stat-value'))) === '4.7', `${p.name} sees average 4.7`)
  }
  ok((await A.page.locator('.card-pick').count()) === 0, 'deck is hidden after reveal (votes locked)')

  // ------------------------------------------------------------------
  section('Late joiner')
  const D = await join('Dee', url)
  await allAgree('Ana=face-up:3 Ben=face-up:8 Cy=face-up:3 Dee=empty:–', 'late joiner Dee is in a revealed round with everyone')
  await A.page.screenshot({ path: SHOTS + '/real-revealed.png' })

  // ------------------------------------------------------------------
  section('New round')
  await D.page.click('text=Start new round')
  await allAgree('Ana=empty: Ben=empty: Cy=empty: Dee=empty:', 'everything cleared')
  for (const p of all()) ok((await p.page.locator('.card-pick.selected').count()) === 0, `${p.name} has no card selected`)
  await pick(C, '13')
  await allAgree('Ana=empty: Ben=empty: Cy=face-down: Dee=empty:', 'voting works in round 2')

  // ------------------------------------------------------------------
  section('Rename in place keeps your vote')
  await B.page.click('.topbar .btn-ghost')
  await B.page.fill('#name', 'Benny')
  await B.page.click('text=Save')
  await allAgree('Ana=empty: Benny=empty: Cy=face-down: Dee=empty:', 'Ben is now Benny everywhere')
  await C.page.click('.topbar .btn-ghost'); await C.page.fill('#name', 'Cyrus'); await C.page.click('text=Save')
  await allAgree('Ana=empty: Benny=empty: Cyrus=face-down: Dee=empty:', 'Cy renamed to Cyrus and still voted')

  // ------------------------------------------------------------------
  section('Someone leaves')
  await D.ctx.close(); delete players.Dee
  await allAgree('Ana=empty: Benny=empty: Cyrus=face-down:', 'Dee disappears after closing the tab', 15000)

  // ------------------------------------------------------------------
  section('Refresh keeps your seat (no duplicate), vote is cleared')
  await B.page.reload()
  ok(await waitFor(async () => (await status(B)) === 'Live'), 'Benny reconnects after refresh')
  await allAgree('Ana=empty: Benny=empty: Cyrus=face-down:', 'still 3 players, no ghost of Benny', 15000)

  // ------------------------------------------------------------------
  section('Network drop: a player misses a reveal and a new round, then catches up')
  await pick(A, '2')
  await allAgree('Ana=face-down: Benny=empty: Cyrus=face-down:', 'Ana voted')
  B.offline = true
  for (const ws of B.sockets) await ws.close({ code: 1006, reason: 'network drop' }).catch(() => {})
  B.sockets.clear()
  ok(await waitFor(async () => (await status(B)) !== 'Live', 25000), `Benny notices the drop (${await status(B)})`)
  await A.page.click('text=Reveal cards')
  await sleep(500)
  await A.page.click('text=Start new round')
  await sleep(300)
  await pick(C, '1')
  ok(await waitFor(() => B.page.locator('.notice').count()), 'Benny sees the "Connection lost. Reconnecting…" notice')
  console.log('  info- while offline Benny sees:', await seats(B), '| status:', await status(B))
  await B.page.screenshot({ path: SHOTS + '/real-offline.png' })
  ok(await waitFor(async () => !(await seats(A)).includes('Benny'), 15000), 'others see Benny drop out while he is offline')
  B.offline = false
  ok(await waitFor(async () => (await status(B)) === 'Live', 30000), 'Benny reconnects automatically')
  ok((await B.page.locator('.notice').count()) === 0, 'notice disappears once reconnected')
  await allAgree('Ana=empty: Benny=empty: Cyrus=face-down:', 'Benny caught up to the new round (Cyrus voted, nothing revealed)', 15000)
  await B.page.click('.card-pick >> text="5"')
  await allAgree('Ana=empty: Benny=face-down: Cyrus=face-down:', "after reconnect Benny's vote reaches everyone")

  // ------------------------------------------------------------------
  section('Simultaneous reveal clicks')
  await pick(A, '3')
  await allAgree('Ana=face-down: Benny=face-down: Cyrus=face-down:', 'all voted')
  await Promise.all([A.page.click('text=Reveal cards'), C.page.click('text=Reveal cards')])
  await allAgree('Ana=face-up:3 Benny=face-up:5 Cyrus=face-up:1', 'consistent result after two people reveal at once')
  await Promise.all([A.page.click('text=Start new round'), B.page.click('text=Start new round')])
  await allAgree('Ana=empty: Benny=empty: Cyrus=empty:', 'consistent after two people start a new round at once')
  const rounds = await Promise.all(all().map((p) => p.page.evaluate(() => 0)))
  ok(rounds.length === 3, 'no page crashed')

  // ------------------------------------------------------------------
  section('Phone layout')
  await C.page.setViewportSize({ width: 360, height: 740 })
  await pick(C, '8')
  await sleep(200)
  ok(!(await C.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)), 'no horizontal scroll at 360px')
  await C.page.screenshot({ path: SHOTS + '/real-phone.png' })

  // ------------------------------------------------------------------
  section('Dark mode and rename dialog')
  await A.page.emulateMedia({ colorScheme: 'dark' })
  const bg = await A.page.evaluate(() => getComputedStyle(document.body).backgroundColor)
  ok(bg === 'rgb(13, 18, 32)', 'dark mode switches the page background (' + bg + ')')
  await A.page.click('.topbar .btn-ghost')
  await A.page.screenshot({ path: SHOTS + '/real-dark-rename.png' })
  await A.page.keyboard.press('Escape')
  ok((await A.page.locator('.overlay').count()) === 0, 'Escape closes the rename dialog')
  await A.page.click('.topbar .btn-ghost')
  await A.page.click('text=Cancel')
  ok((await A.page.locator('.overlay').count()) === 0, 'Cancel closes the rename dialog')

  section('Console')
  for (const p of all()) {
    const relevant = p.errors.filter((e) => !/Download the React DevTools/.test(e))
    ok(relevant.length === 0, `${p.name}: no console errors/warnings${relevant.length ? ': ' + relevant.slice(0, 3).join(' | ') : ''}`)
  }

  await browser.close()
  console.log(failures ? `\n${failures} FAILED` : '\nALL PASSED')
  process.exit(failures ? 1 : 0)
})().catch((e) => { console.error(e); process.exit(2) })
