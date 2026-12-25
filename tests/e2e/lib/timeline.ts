import type { Heard } from './detect.ts';
import { CYCLE } from './notes.ts';
import type { Source } from './notes.ts';
import type { Side } from './network.ts';

export const BEAT_SEC = 0.5;
export const SONG_BEATS = 92;

/** The app's hidden sync-test song, in beats. Kept here on purpose: the tests must not trust the app's copy. */
export interface Section { name: string; from: number; to: number; leader: Side; sings: Side[]; replayOf?: number }
export const SECTIONS: Section[] = [
  { name: 'solo A', from: 8, to: 24, leader: 'A', sings: ['A'] },
  { name: 'together, A leads', from: 24, to: 40, leader: 'A', sings: ['A', 'B'] },
  { name: 'solo B', from: 44, to: 60, leader: 'B', sings: ['B'] },
  { name: 'together again, B leads', from: 60, to: 76, leader: 'B', sings: ['A', 'B'], replayOf: 24 },
  { name: 'outro together', from: 80, to: 88, leader: 'B', sings: ['A', 'B'] },
];

export function beatsFor(side: Side): number[] {
  return SECTIONS.filter((s) => s.sings.includes(side)).flatMap((s) => Array.from({ length: s.to - s.from }, (_, i) => s.from + i));
}

export interface Beat { beat: number; at: number }

/** Numbers the track notes someone heard. Survives lost beats and handover jumps of up to two beats. */
export function trackBeats(heard: Heard[]): Beat[] {
  const out: Beat[] = [];
  for (const h of heard) {
    if (h.source !== 'track') continue;
    const last = out.at(-1);
    let beat = h.slot;
    if (last) {
      const about = last.beat + Math.round((h.at - last.at) / BEAT_SEC);
      beat = about + ((((h.slot - about) % CYCLE) + CYCLE + 2) % CYCLE) - 2;
    }
    out.push({ beat, at: h.at });
  }
  return out;
}

/** How far each of `voice`'s notes is from the track beat it was sung for, one entry per beat heard; null when absent. */
export function offBeat(heard: Heard[], voice: Source, beats: Beat[], shift = 0): { beat: number; ms: number | null }[] {
  const notes = heard.filter((h) => h.source === voice);
  return beats.map(({ beat, at }) => {
    const slot = (((beat - shift) % CYCLE) + CYCLE) % CYCLE;
    let ms: number | null = null;
    for (const n of notes) {
      const d = (n.at - at) * 1000;
      if (n.slot === slot && Math.abs(d) < 1200 && (ms === null || Math.abs(d) < Math.abs(ms))) ms = d;
    }
    return { beat, ms };
  });
}
