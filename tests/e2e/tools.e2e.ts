import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addNote, pitch, renderTrack, toWav } from './lib/notes.ts';
import { detectNotes } from './lib/detect.ts';
import { align, describe } from './lib/align.ts';
import { UdpLink, tcpLink } from './lib/network.ts';
import type { Link } from './lib/network.ts';
import { hearAll, Person } from './lib/person.ts';
import { connectCall } from './fixtures/call.ts';
import http from 'node:http';

const BEAT = 0.5;
const RATE = 44100;

/** A made-up take: track and A on the beat, B off by `lateMs`, over some hiss. */
function take(lateMs: (beat: number) => number, shift = 0) {
  const x = renderTrack(RATE, 24, BEAT, 0.3, 0.2);
  for (let k = 0; k < 24; k++) {
    addNote(x, RATE, 0.3 + k * BEAT, pitch('A', k), 0.1);
    addNote(x, RATE, 0.3 + k * BEAT + lateMs(k) / 1000, pitch('B', k - shift), 0.05);
  }
  for (let i = 0; i < x.length; i++) x[i] += (Math.random() - 0.5) * 0.01;
  return detectNotes(x, RATE);
}

test('the ruler reads known offsets to within 2 ms', () => {
  for (const late of [0, 5, -12, 29, 31, 80, -200, 260, 700]) {
    const r = align(take(() => late), 'B', 'A', { beatSec: BEAT, from: 1.5, to: 10 });
    assert.equal(r.missing, 0);
    assert.ok(r.offsets.every((o) => Math.abs(o - late) < 2), `${late} ms read as ${describe(r)}`);
  }
});

test('the ruler catches one bad note, a missing voice, and the wrong replay', () => {
  const one = align(take((k) => (k === 12 ? 45 : 0)), 'B', 'A', { beatSec: BEAT });
  assert.ok(Math.abs(one.worst - 45) < 2, describe(one));
  const silent = align(detectNotes(renderTrack(RATE, 10, BEAT, 0.3), RATE), 'B', 'track', { beatSec: BEAT });
  assert.equal(silent.offsets.length, 0);
  assert.equal(silent.missing, 10);
  const replay = take(() => 0, 36);
  assert.ok(align(replay, 'B', 'track', { beatSec: BEAT, from: 3, to: 10, replayShift: 36 }).worst < 2);
  assert.ok(align(replay, 'B', 'track', { beatSec: BEAT, from: 3, to: 10 }).worst > 400);
});

test('the web link delays page and WebSocket traffic both ways', async () => {
  const server = http.createServer((_, res) => res.end('ok')).listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
  const link = await tcpLink((server.address() as any).port, () => 75);
  const t = performance.now();
  assert.equal(await (await fetch(`http://127.0.0.1:${link.port}`)).text(), 'ok');
  const took = performance.now() - t;
  link.close(); server.close();
  assert.ok(took >= 148 && took < 500, `round trip took ${took} ms`);
});

async function call(mode: 'ordinary' | 'led', link: Link, seconds = 14) {
  const net = new UdpLink(link);
  const [a, b] = await Promise.all((['A', 'B'] as const).map((s) => Person.arrive(s, net, { beatSec: BEAT })));
  try {
    await connectCall(a, b, mode, toWav(renderTrack(48000, 40, BEAT), 48000));
    await Promise.all([a.sing(), b.sing()]);
    await a.page.waitForTimeout(2000);
    await Promise.all([a.recording(), b.recording()]);
    const at = Date.now() + 500;
    await Promise.all([a, b].map((p) => p.page.evaluate((t) => (window as any).__play(t), at)));
    await a.page.waitForTimeout(seconds * 1000);
    const [ra, rb, sa, sb] = [await a.recording(), await b.recording(), await a.callStats(), await b.callStats()];
    assert.deepEqual([...a.errors, ...b.errors], []);
    return { ra, rb, sa, sb, net };
  } finally { await Promise.all([a.leave(), b.leave()]); await net.close(); }
}

/** Median time for A's voice to travel from A's mouth to B's ears. */
function mouthToEar(ra: any, rb: any) {
  const sung = detectNotes(ra.mouth, ra.rate).filter((h) => h.source === 'A').map((h) => ({ ...h, at: h.at + ra.wallStart / 1000 }));
  const got = detectNotes(rb.ear, rb.rate).filter((h) => h.source === 'A').map((h) => ({ ...h, at: h.at + rb.wallStart / 1000 }));
  const d = sung.flatMap((s) => { const g = got.find((x) => x.slot === s.slot && x.at > s.at - 0.05); return g && g.at - s.at < 2 ? [(g.at - s.at) * 1000] : []; });
  return d.sort((x, y) => x - y)[d.length >> 1];
}

test('the simulated distance reaches the voices, not just the page', async (t) => {
  const [near, far] = await Promise.all([
    call('led', { aToB: { delayMs: 0 }, bToA: { delayMs: 0 } }, 8),
    call('led', { aToB: { delayMs: 150, loss: 0.02 }, bToA: { delayMs: 90 } }, 8),
  ]);
  const [nearMs, farMs] = [mouthToEar(near.ra, near.rb), mouthToEar(far.ra, far.rb)];
  t.diagnostic(`WebRTC round trip: ${near.sa.rttMs.toFixed(0)} ms near, ${far.sa.rttMs.toFixed(0)} ms far`);
  t.diagnostic(`mouth to ear: ${nearMs.toFixed(0)} ms near, ${farMs.toFixed(0)} ms far`);
  t.diagnostic(`dropped ${far.net.stats.aToB.lost} of ${far.net.stats.aToB.sent}; browser counted ${far.sb.lost} lost`);
  assert.ok(far.sa.rttMs > 235 && far.sa.rttMs < 270);
  // The browser's own buffer varies between calls, so the difference is not exactly 150 ms,
  // but nothing can arrive faster than the distance allows.
  assert.ok(farMs >= 150 && farMs < 400 && farMs - nearMs > 90, `${nearMs} ms near, ${farMs} ms far`);
  assert.ok(far.sb.lost > 0);
});

test('an ordinary video call fails the 30 ms target, so passing it means something', async (t) => {
  const { ra, rb } = await call('ordinary', { aToB: { delayMs: 120, jitterMs: 5 }, bToA: { delayMs: 120, jitterMs: 5 } });
  const atA = align(hearAll(ra), 'B', 'A', { beatSec: BEAT }), atB = align(hearAll(rb), 'A', 'B', { beatSec: BEAT });
  t.diagnostic(`A hears B: ${describe(atA)}`); t.diagnostic(`B hears A: ${describe(atB)}`);
  assert.ok(atA.median > 120 && atB.median > 120);
});

test('singing along to one mix is in time for the person following', async (t) => {
  const { rb } = await call('led', { aToB: { delayMs: 120, jitterMs: 5 }, bToA: { delayMs: 120, jitterMs: 5 } });
  const heard = hearAll(rb);
  const mic = align(heard, 'A', 'track', { beatSec: BEAT }), sung = align(heard, 'B', 'track', { beatSec: BEAT });
  t.diagnostic(`A against the track: ${describe(mic)}`); t.diagnostic(`B against the track: ${describe(sung)}`);
  assert.ok(sung.offsets.length >= 15);
  assert.ok(sung.p95 < 30);
});
