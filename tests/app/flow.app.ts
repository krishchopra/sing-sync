// The app in two real browsers: joining, choosing a song and parts, reloading. Run with `npm run test:app`.
// Timing accuracy over a slow network is covered separately in tests/e2e.
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { once } from 'node:events'
import { after, before, test } from 'node:test'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright'

const PORT = Number(process.env.APP_TEST_PORT ?? 4180)
const URL_ = `http://localhost:${PORT}`
let server: ChildProcess
let browser: Browser

before(async () => {
  server = spawn(process.execPath, ['--import', 'tsx', 'server/index.ts'], { env: { ...process.env, PORT: String(PORT), ICE_SERVERS: '[]' }, stdio: ['ignore', 'pipe', 'inherit'] })
  await once(server.stdout!, 'data')
  browser = await chromium.launch({ args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] })
})
after(async () => {
  await browser?.close()
  server?.kill()
})

const context = (camera = true) => browser.newContext({ permissions: camera ? ['microphone', 'camera'] : ['microphone'] })

async function open(c: BrowserContext, name: string, link?: string): Promise<Page> {
  const page = await c.newPage()
  page.on('pageerror', (e) => assert.fail(`${name}: ${e.message}`))
  await page.goto(link ?? URL_ + '/')
  await page.getByTestId('name-input').fill(name)
  await page.getByTestId(link ? 'join-room' : 'create-room').click()
  await page.waitForURL('**/r/*')
  return page
}
const connected = (p: Page) => p.locator('[data-testid=partner-status][data-state=connected]').waitFor({ timeout: 10_000 })
const startable = (p: Page) => p.locator('[data-testid=start-song]:enabled').waitFor({ timeout: 10_000 })

test('two people join by link, and parts chosen by one show up for the other', async () => {
  const [ca, cb] = [await context(), await context()]
  const a = await open(ca, 'Ann')
  const b = await open(cb, 'Ben', a.url())
  await Promise.all([a, b].flatMap((p) => [connected(p), startable(p)]))
  await a.getByRole('group', { name: 'Who sings Verse 2' }).getByRole('button', { name: 'You' }).click()
  await b.getByRole('group', { name: 'Who sings Verse 2' }).locator('button[aria-pressed=true]', { hasText: 'Ann' }).waitFor()

  // Ann reloads, keeps the seat and gets back into the call.
  await a.reload()
  await a.getByTestId('join-room').click()
  await Promise.all([connected(a), connected(b), startable(b)])
  assert.match(await a.locator('.face').nth(1).innerText(), /Ann/)

  await b.getByTestId('start-song').click()
  await Promise.all([a, b].map((p) => p.waitForFunction(() => Number(document.querySelector<HTMLElement>('[data-testid=song-position]')?.dataset.ms) > 1000, null, { timeout: 15_000 })))
  await a.getByTestId('stop-song').click()
  await Promise.all([a, b].map((p) => p.getByTestId('start-song').waitFor()))
  await Promise.all([ca.close(), cb.close()])
})

test('a third person is turned away, and a dead link says so', async () => {
  const cs = await Promise.all([context(), context(), context(), context()])
  const a = await open(cs[0], 'Ann')
  await connected(await open(cs[1], 'Ben', a.url()))
  await (await open(cs[2], 'Cat', a.url())).getByText('This room is full').waitFor()
  await (await open(cs[3], 'Dan', `${URL_}/r/nosuchroom`)).getByText('This room has closed').waitFor()
  await Promise.all(cs.map((c) => c.close()))
})

test('someone without a camera can still sing', async () => {
  const [ca, cb] = [await context(false), await context()]
  await ca.addInitScript(() => {
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    navigator.mediaDevices.getUserMedia = (c) => (c?.video ? Promise.reject(new DOMException('no', 'NotFoundError')) : real(c))
  })
  const a = await open(ca, 'Ann')
  const b = await open(cb, 'Ben', a.url())
  await Promise.all([connected(a), connected(b)])
  // Ann opened the call without video, and must still receive Ben's.
  await a.waitForFunction(() => (document.querySelector('.face video') as HTMLVideoElement)?.videoWidth > 0, null, { timeout: 10_000 })
  await Promise.all([ca.close(), cb.close()])
})

/** 30 s of noise, with the "chorus" at 12.2 s repeated exactly at 22.7 s. */
function wav(): Buffer {
  const rate = 8000
  const pcm = new Int16Array(30 * rate)
  let seed = 3
  for (let i = 0; i < pcm.length; i++) pcm[i] = (((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1) * 6000
  pcm.copyWithin(22.7 * rate, 12.2 * rate, 18.2 * rate)
  const h = Buffer.alloc(44)
  h.write('RIFF', 0); h.writeUInt32LE(36 + pcm.byteLength, 4); h.write('WAVEfmt ', 8); h.writeUInt32LE(16, 16)
  h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(rate, 24); h.writeUInt32LE(rate * 2, 28)
  h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(pcm.byteLength, 40)
  return Buffer.concat([h, Buffer.from(pcm.buffer)])
}

test('add your own track, find its lyrics, and have it remembered next time', async () => {
  const [ca, cb] = [await context(), await context()]
  await ca.route('https://lrclib.net/**', (route) => {
    assert.equal(new URL(route.request().url()).searchParams.get('track_name'), 'Test Tune')
    return route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: [{ id: 1, trackName: 'Test Tune', artistName: 'Nobody', albumName: '', duration: 30, plainLyrics: 'alone now\nstill alone\n\nla la la\nall of us\n\nthe other one\n\nla la la\nall of us',
        syncedLyrics: '[00:03.00]alone now\n[00:06.00]still alone\n[00:12.20]la la la\n[00:15.00]all of us\n[00:19.50]the other one\n[00:22.50]la la la\n[00:25.40]all of us' }],
    })
  })
  const a = await open(ca, 'Ann')
  const b = await open(cb, 'Ben', a.url())
  await Promise.all([startable(a), startable(b)])

  await a.getByTestId('change-song').click()
  await a.getByTestId('song-file').setInputFiles({ name: 'Nobody - Test Tune (Karaoke Version).wav', mimeType: 'audio/wav', buffer: wav() })
  await a.getByRole('button', { name: 'Find lyrics' }).click()
  await a.getByRole('button', { name: /Test Tune.*with timing/s }).click()
  await a.getByTestId('use-song').click()
  await b.getByRole('heading', { name: 'Test Tune' }).waitFor()
  await Promise.all([startable(a), startable(b)])

  await a.getByRole('button', { name: /^the other one/ }).click()
  await b.getByRole('button', { name: /the other one.*Ben|the other one.*Ann|the other one.*You|the other one.*Together/ }).waitFor()

  const saved = await a.evaluate(() => new Promise<any>((resolve) => {
    const open = indexedDB.open('sing-sync')
    open.onsuccess = () => (open.result.transaction('songs').objectStore('songs').getAll().onsuccess = (e: any) => resolve(e.target.result.find((s: any) => s.file)?.song))
  }))
  const [first, again] = saved.sections.filter((s: any) => s.name === 'Chorus')
  assert.equal(again.repeatOf, first.id)
  assert.ok(Math.abs(again.startMs - first.startMs - 10_500) < 1, `chorus repeats ${again.startMs - first.startMs} ms later`)

  // A new room another day: the song is one click away.
  await a.close()
  const later = await open(ca, 'Ann')
  await later.getByTestId('change-song').click()
  await later.getByRole('button', { name: /^Test Tune/ }).click()
  await later.getByRole('heading', { name: 'Test Tune' }).waitFor()
  await Promise.all([ca.close(), cb.close()])
})

test('plain pasted lyrics can be timed by tapping', async () => {
  const c = await context()
  const a = await open(c, 'Ann')
  await a.getByTestId('change-song').click()
  await a.getByTestId('song-file').setInputFiles({ name: 'tapped.wav', mimeType: 'audio/wav', buffer: wav() })
  await a.getByText('Paste lyrics instead').click()
  await a.getByTestId('paste-lyrics').fill('one\ntwo\n\nthree')
  await a.getByRole('button', { name: 'Use these lyrics' }).click()
  await a.getByRole('button', { name: 'Play the song' }).click()
  for (let i = 0; i < 3; i++) {
    await a.waitForTimeout(400)
    await a.getByRole('button', { name: 'Tap as this line begins' }).click()
  }
  await a.getByTestId('use-song').click()
  await a.getByRole('heading', { name: 'tapped', level: 1 }).waitFor()
  await c.close()
})
