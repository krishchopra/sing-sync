import { describe as group, before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import net from 'node:net';
import { mkdirSync, writeFileSync } from 'node:fs';
import { renderTrack, toWav } from './lib/notes.ts';
import { tcpLink, UdpLink } from './lib/network.ts';
import type { Link, Side } from './lib/network.ts';
import { hearAll, Person } from './lib/person.ts';
import type { Device, Recording } from './lib/person.ts';
import { detectNotes } from './lib/detect.ts';
import type { Heard } from './lib/detect.ts';
import { BEAT_SEC, beatsFor, offBeat, SECTIONS, SONG_BEATS, trackBeats } from './lib/timeline.ts';
import type { Section } from './lib/timeline.ts';

/** Two voices closer than this sound together. */
const TARGET_MS = 30;

interface Scenario { name: string; link: Link; skewMs?: number; devices?: Record<Side, Device> }
const wired: Device = { outputMs: 10, inputMs: 5 };
const SCENARIOS: Scenario[] = [
  {
    name: 'opposite sides of the world', skewMs: 1700,
    link: { aToB: { delayMs: 130, jitterMs: 5, loss: 0.005 }, bToA: { delayMs: 130, jitterMs: 5, loss: 0.005 } },
  },
  {
    name: 'a bad, lopsided connection', skewMs: -2300,
    link: { aToB: { delayMs: 170, jitterMs: 15, loss: 0.02 }, bToA: { delayMs: 80, jitterMs: 15, loss: 0.02 } },
  },
  {
    name: 'slow headphones and mics that report their delay',
    link: { aToB: { delayMs: 110, jitterMs: 3 }, bToA: { delayMs: 110, jitterMs: 3 } },
    devices: { A: { outputMs: 40, inputMs: 25 }, B: { outputMs: 70, inputMs: 40 } },
  },
];

const root = new URL('../../', import.meta.url).pathname;
const only = process.env.SCENARIO;
/** BENCH=1 runs the same checks on the singing engine alone, without the app around it. */
const bench = !!process.env.BENCH;
let server: ChildProcess, port: number;

before(async () => {
  const s = net.createServer().listen(0, '127.0.0.1');
  await new Promise((r) => s.once('listening', r));
  port = (s.address() as net.AddressInfo).port;
  await new Promise((r) => s.close(r));
  server = spawn(process.execPath, ['--import', 'tsx', bench ? 'tests/e2e/fixtures/bench/server.ts' : 'server/index.ts'], {
    cwd: root, stdio: ['ignore', 'inherit', 'inherit'],
    env: { ...process.env, NODE_ENV: 'production', PORT: String(port), ICE_SERVERS: '[]' },
  });
  for (let i = 0; ; i++) {
    if (await fetch(`http://localhost:${port}/`).then((r) => r.ok, () => false)) break;
    assert.ok(i < 100 && server.exitCode === null, 'the app server did not start; run npm run build first');
    await new Promise((r) => setTimeout(r, 100));
  }
});
after(() => { server?.kill(); });

const id = (x: string) => `[data-testid="${x}"]`;

interface Session { live: Record<Side, Heard[]>; duet: Record<Side, Heard[]>; people: Record<Side, Person> }

async function singTheSong(sc: Scenario): Promise<Session> {
  const link = new UdpLink(sc.link);
  const half = (p: { delayMs: number }) => p.delayMs / 2;
  const web = await Promise.all((['A', 'B'] as const).map(() => tcpLink(port, () => (half(sc.link.aToB) + half(sc.link.bToA)) / 2)));
  const [a, b] = await Promise.all((['A', 'B'] as const).map((s) =>
    Person.arrive(s, link, { beatSec: BEAT_SEC, device: sc.devices?.[s] ?? wired, clockSkewMs: s === 'B' ? sc.skewMs : 0 })));
  const both = [a, b];
  try {
    const wav = toWav(renderTrack(48000, SONG_BEATS, BEAT_SEC), 48000);
    for (const p of both) await p.page.route('**/songs/sync-test.wav', (r) => r.fulfill({ body: wav, contentType: 'audio/wav' }));

    await a.page.goto(`http://localhost:${web[0].port}/?song=sync-test`);
    await a.page.locator(id('name-input')).fill('Ana');
    await a.page.locator(id('create-room')).click();
    await a.page.waitForURL(/\/r\/[^/]+/);
    await b.page.goto(`http://localhost:${web[1].port}${new URL(a.page.url()).pathname}`);
    await b.page.locator(id('name-input')).fill('Ben');
    await b.page.locator(id('join-room')).click();
    for (const p of both) await p.page.locator(`${id('partner-status')}[data-state="connected"]`).waitFor({ state: 'attached', timeout: 30_000 });
    // People talk for a moment first; it is also when the app gets to measure the line.
    await a.page.waitForTimeout(4000);

    await Promise.all(both.map((p) => p.recording()));
    await Promise.all(both.map((p) => p.sing(beatsFor(p.side))));
    await a.page.locator(id('start-song')).click();
    const started = Date.now();
    for (const p of both) {
      await p.page.locator(`${id('play-duet')}:not([disabled])`).waitFor({ timeout: 150_000 });
      console.log(`${p.side}: duet ready ${((Date.now() - started) / 1000 - 48).toFixed(1)} s after the song ended`);
    }
    const stats = await Promise.all(both.map((p) => p.callStats()));
    const expected = sc.link.aToB.delayMs + sc.link.bToA.delayMs;
    assert.ok(stats.every((s) => s.rttMs >= expected - 2), `calls must cross the simulated distance: ${JSON.stringify(stats)}`);
    await Promise.all(both.map((p) => p.hush()));
    if (bench) for (const p of both) console.log(p.side, await p.page.evaluate(() => JSON.stringify((window as any).__engine.diagnostics())));
    const [la, lb] = await Promise.all(both.map((p) => p.recording()));

    await a.page.locator(id('play-duet')).click();
    await a.page.waitForTimeout((SONG_BEATS * BEAT_SEC + 3) * 1000);
    const [da, db] = await Promise.all(both.map((p) => p.recording()));
    for (const [n, r] of Object.entries({ 'live-A': la, 'live-B': lb, 'duet-A': da, 'duet-B': db })) keep(sc, n, r);
    return {
      live: { A: hearAll(la), B: hearAll(lb) },
      duet: { A: detectNotes(da.ear, da.rate), B: detectNotes(db.ear, db.rate) },
      people: { A: a, B: b },
    };
  } finally {
    await Promise.all(both.map((p) => p.leave()));
    web.forEach((w) => w.close());
    await link.close();
  }
}

/** Set KEEP_AUDIO=<folder> to listen to what each side heard. */
function keep(sc: Scenario, name: string, r: Recording) {
  if (!process.env.KEEP_AUDIO) return;
  mkdirSync(process.env.KEEP_AUDIO, { recursive: true });
  const path = `${process.env.KEEP_AUDIO}/${sc.name.replaceAll(/\W+/g, '-')}-${name}`;
  writeFileSync(`${path}-ear.wav`, toWav(r.ear, r.rate));
  if (name.startsWith('live')) writeFileSync(`${path}-mouth.wav`, toWav(r.mouth, r.rate));
}

const other = (s: Side): Side => (s === 'A' ? 'B' : 'A');

/**
 * Every beat of the section must be there and within the target. Live, one note per section may be lost to the
 * network. Recordings get no such allowance: a note bent out of tune also counts as missing, since it is no longer the
 * pitch that was sung.
 */
function inTime(t: { diagnostic(m: string): void }, what: string, found: { ms: number | null }[], beats: number, mayLose = 1) {
  const ms = found.flatMap((f) => (f.ms === null ? [] : [f.ms])).sort((x, y) => x - y);
  const worst = ms.length ? ms.reduce((w, x) => (Math.abs(x) > Math.abs(w) ? x : w), 0) : NaN;
  const line = `${what}: median ${ms.length ? ms[ms.length >> 1].toFixed(1) : '-'} ms, worst ${worst.toFixed(1)} ms, ${ms.length} of ${beats} beats`;
  t.diagnostic(line);
  assert.ok(ms.length >= beats - mayLose, `missing notes. ${line}`);
  assert.ok(Math.abs(worst) <= TARGET_MS, `outside ${TARGET_MS} ms. ${line}`);
}

for (const sc of SCENARIOS.filter((s) => !only || s.name.includes(only))) {
  group(sc.name, () => {
    let s: Session;
    before(async () => { s = await singTheSong(sc); });
    const during = (heard: Heard[], sec: Section) => trackBeats(heard).filter((b) => b.beat >= sec.from && b.beat < sec.to);

    test('nothing broke in either browser', () => assert.deepEqual([...s.people.A.errors, ...s.people.B.errors], []));

    for (const sec of SECTIONS) {
      const follower = other(sec.leader);
      test(`${sec.name}: ${follower} hears ${sec.leader} in time with the music`, (t) =>
        inTime(t, `${sec.leader} against the track in ${follower}'s ears`, offBeat(s.live[follower], sec.leader, during(s.live[follower], sec)), sec.to - sec.from));

      test(`${sec.name}: the music never stumbles for either singer`, (t) => {
        for (const side of ['A', 'B'] as const) {
          const beats = during(s.live[side], sec);
          const steps = beats.slice(1).map((b, i) => (b.at - beats[i].at - (b.beat - beats[i].beat) * BEAT_SEC) * 1000);
          t.diagnostic(`${side}: ${beats.length} beats, largest wobble ${Math.max(...steps.map(Math.abs)).toFixed(1)} ms`);
          assert.ok(beats.length >= sec.to - sec.from - 1, `${side} heard only ${beats.length} beats`);
          assert.ok(steps.every((x) => Math.abs(x) <= TARGET_MS), `${side}: ${steps.map((x) => x.toFixed(0))}`);
        }
      });

      if (sec.sings.length === 2) test(`${sec.name}: ${follower}'s harmony lands on ${sec.leader}'s voice`, (t) => {
        const beats = during(s.live[follower], sec);
        const lead = offBeat(s.live[follower], sec.leader, beats), mine = offBeat(s.live[follower], follower, beats);
        inTime(t, 'voice against voice', mine.map((m, i) => ({ ms: m.ms === null || lead[i].ms === null ? null : m.ms - lead[i].ms! })), sec.to - sec.from);
      });

      test(`${sec.name}: ${sec.leader} is never distracted by a late voice`, (t) => {
        const heard = s.live[sec.leader], beats = during(heard, sec);
        const span = heard.filter((h) => h.source === follower && h.at > beats[0].at - 0.1 && h.at < beats.at(-1)!.at + 0.2);
        const late = span.filter((h) => !beats.some((b) => Math.abs(h.at - b.at) * 1000 <= TARGET_MS));
        t.diagnostic(`${span.length} partner notes heard while leading, ${late.length} out of time`);
        assert.equal(late.length, 0);
      });

      if (sec.replayOf !== undefined) test(`${sec.name}: ${sec.leader} hears the earlier harmony, in time`, (t) =>
        inTime(t, `${follower}'s earlier take in ${sec.leader}'s ears`,
          offBeat(s.live[sec.leader], follower, during(s.live[sec.leader], sec), sec.from - sec.replayOf!), sec.to - sec.from, 0));
    }

    for (const side of ['A', 'B'] as const) for (const sec of SECTIONS) {
      test(`final duet on ${side}'s side, ${sec.name}: every voice is in time`, (t) => {
        const beats = during(s.duet[side], sec);
        for (const v of sec.sings) inTime(t, `${v} against the track`, offBeat(s.duet[side], v, beats), sec.to - sec.from, 0);
        if (sec.sings.length === 2) {
          const [x, y] = [offBeat(s.duet[side], 'A', beats), offBeat(s.duet[side], 'B', beats)];
          inTime(t, 'voice against voice', x.map((p, i) => ({ ms: p.ms === null || y[i].ms === null ? null : p.ms - y[i].ms! })), sec.to - sec.from, 0);
        }
      });
    }
  });
}
