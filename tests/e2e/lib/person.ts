import { readFileSync } from 'node:fs';
import { chromium } from 'playwright';
import type { Browser, Page } from 'playwright';
import { CYCLE, NOTE_SEC, pitch, RAMP_SEC } from './notes.ts';
import { detectNotes } from './detect.ts';
import type { Heard } from './detect.ts';
import type { Side, UdpLink } from './network.ts';

const file = (p: string) => readFileSync(new URL(`../page/${p}`, import.meta.url), 'utf8');

/** Handing the synthetic voice to the page takes this long, much like a sound card's input buffer (measured: 21 to 24 ms). */
const CAPTURE_MS = 22;

export interface Device {
  /** Real headphone and microphone delay. */
  outputMs: number; inputMs: number;
  /** What the browser claims those delays are. Defaults to the truth. */
  reportedOutputMs?: number; reportedInputMs?: number;
}

export interface Recording {
  rate: number;
  /** What reached this person's ears, and what left their mouth, sample-aligned. */
  ear: Float32Array; mouth: Float32Array;
  /** Real time of the first sample in epoch ms, good to about 10 ms, for one-way delay only. */
  wallStart: number;
}

export class Person {
  side: Side; browser: Browser; page: Page; errors: string[] = [];
  private constructor(side: Side, browser: Browser, page: Page) { this.side = side; this.browser = browser; this.page = page; }

  static async arrive(side: Side, link: UdpLink, opts: { beatSec: number; device?: Device; clockSkewMs?: number }): Promise<Person> {
    const device = opts.device ?? { outputMs: 0, inputMs: 0 };
    const browser = await chromium.launch({
      args: [
        '--autoplay-policy=no-user-gesture-required',
        '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
        // The link needs the real local address instead of an anonymised one.
        '--disable-features=WebRtcHideLocalIpsWithMdns',
        '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
      ],
    });
    const page = await (await browser.newContext()).newPage();
    const person = new Person(side, browser, page);
    page.on('pageerror', (e) => person.errors.push(String(e)));
    page.on('console', (m) => { if (m.type() === 'error') person.errors.push(m.text()); });
    // A candidate this page was given belongs to the other person.
    await page.exposeFunction('__relayCandidate', (line: string) => link.rewrite(side === 'A' ? 'B' : 'A', line));
    const slots = Array.from({ length: CYCLE }, (_, i) => i);
    const cfg = {
      worklet: file('ear.worklet.js'),
      noCamera: !!process.env.NO_CAMERA,
      clockSkewMs: opts.clockSkewMs ?? 0,
      reportedOutputMs: device.reportedOutputMs ?? device.outputMs,
      reportedInputMs: device.reportedInputMs ?? device.inputMs + CAPTURE_MS,
      ear: {
        beatSec: opts.beatSec, noteSec: NOTE_SEC, rampSec: RAMP_SEC, threshold: 0.03, singing: null,
        outputMs: device.outputMs, inputMs: device.inputMs,
        trackHz: slots.map((s) => pitch('track', s)), voiceHz: slots.map((s) => pitch(side, s)),
      },
    };
    await page.addInitScript(`window.__e2eConfig = ${JSON.stringify(cfg)};\n${file('inject.js')}`);
    return person;
  }

  /** Start following the beat; `beats` limits which beats are sung (all when omitted). */
  async sing(beats: number[] | null = null) { await this.page.evaluate((b) => (window as any).__e2e.sing(true, b), beats); }
  async hush() { await this.page.evaluate(() => (window as any).__e2e.sing(false)); }

  /** Everything heard and sung since the last call. */
  async recording(): Promise<Recording> {
    const r = await this.page.evaluate(() => (window as any).__e2e.take());
    const unpack = (b64: string) => {
      const b = Buffer.from(b64, 'base64');
      const out = new Float32Array(b.length / 2);
      for (let i = 0; i < out.length; i++) out[i] = b.readInt16LE(i * 2) / 32768;
      return out;
    };
    return { rate: r.rate, ear: unpack(r.ear), mouth: unpack(r.mouth), wallStart: r.wallAtZero + r.start * 1000 };
  }

  /** WebRTC's own opinion of the connection, as a second witness for the simulated delay. */
  async callStats(): Promise<{ rttMs: number; lost: number; received: number; concealed: number }> {
    return this.page.evaluate(async () => {
      const out = { rttMs: NaN, lost: 0, received: 0, concealed: 0 };
      for (const pc of (window as any).__pcs as RTCPeerConnection[]) {
        if (pc.connectionState !== 'connected') continue;
        (await pc.getStats()).forEach((s: any) => {
          if (s.type === 'candidate-pair' && s.nominated) out.rttMs = (s.totalRoundTripTime / s.responsesReceived) * 1000;
          if (s.type === 'inbound-rtp' && s.kind === 'audio') { out.lost += s.packetsLost; out.received += s.packetsReceived; out.concealed += s.concealedSamples / Math.max(1, s.totalSamplesReceived); }
        });
      }
      return out;
    });
  }

  leave() { return this.browser.close(); }
}

/** What someone in the same room would hear: sound in the ears and their own voice, on one timeline. */
export function hearAll(r: Recording): Heard[] {
  const mix = new Float32Array(r.ear.length);
  for (let i = 0; i < mix.length; i++) mix[i] = r.ear[i] + r.mouth[i];
  return detectNotes(mix, r.rate);
}
