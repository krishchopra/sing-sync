import { CYCLE, NOTE_SEC, pitch, SOURCES } from './notes.ts';
import type { Source } from './notes.ts';

export interface Heard { source: Source; slot: number; at: number; level: number }

/**
 * Finds every note in a recording and when it started, in seconds from the first sample.
 * Follows the loudness of each pitch through a 20 ms window (over which the pitches do not
 * leak into each other), then slides one note length along it: the sum peaks where the two
 * line up. Loudness, not phase, so a tiny splice inside a note does not shift its start.
 */
export function detectNotes(x: Float32Array, rate: number, minLevel = 0.01): Heard[] {
  const heard: Heard[] = [];
  const win = Math.round(NOTE_SEC * rate);
  const hop = Math.round(rate / 1000);
  const frames = Math.floor((x.length - win) / hop) + 1;
  if (frames < 3) return heard;
  for (const source of SOURCES) for (let slot = 0; slot < CYCLE; slot++) {
    const w = (2 * Math.PI * pitch(source, slot)) / rate;
    const re = new Float64Array(x.length + 1), im = new Float64Array(x.length + 1);
    for (let i = 0; i < x.length; i++) {
      re[i + 1] = re[i] + x[i] * Math.cos(w * i);
      im[i + 1] = im[i] + x[i] * Math.sin(w * i);
    }
    // short[g] is centred on g * hop.
    const short = new Float64Array(frames + Math.ceil(win / hop) + 1);
    const half = Math.round(0.01 * rate);
    for (let g = 0; g < short.length; g++) {
      const lo = Math.min(x.length, Math.max(0, g * hop - half)), hi = Math.min(x.length, g * hop + half);
      short[g] = (1 / half) * Math.hypot(re[hi] - re[lo], im[hi] - im[lo]);
    }
    const sum = new Float64Array(short.length + 1);
    for (let g = 0; g < short.length; g++) sum[g + 1] = sum[g] + short[g];
    const span = Math.round(win / hop);
    const mag = new Float64Array(frames);
    for (let f = 0; f < frames; f++) mag[f] = (sum[f + span] - sum[f]) / span;
    // A peak must be the largest value within a note length either side.
    const guard = Math.round((NOTE_SEC * rate) / hop);
    for (let f = 1; f < frames - 1; f++) {
      const m = mag[f];
      if (m < minLevel || m < mag[f - 1] || m <= mag[f + 1]) continue;
      let top = true;
      for (let g = Math.max(0, f - guard); g <= Math.min(frames - 1, f + guard) && top; g++) top = mag[g] <= m;
      if (!top) continue;
      heard.push({ source, slot, at: ((f + edgeOffset(mag, f, guard)) * hop) / rate, level: m });
    }
  }
  heard.sort((p, q) => p.at - q.at);
  // A note's edges leak faintly into other pitches. One source only ever sounds one note at a
  // time, so there a stray is anything clearly quieter; between sources it must be far quieter.
  return heard.filter((h) => !heard.some((o) =>
    o !== h && Math.abs(o.at - h.at) < NOTE_SEC && o.level > h.level * (o.source === h.source ? 2 : 8)));
}

/** The correlation is a triangle; intersecting its two sides is steadier than its rounded tip. */
function edgeOffset(mag: Float64Array, f: number, guard: number): number {
  const level = mag[f] * 0.6;
  let l = f, r = f;
  while (l > 0 && f - l < guard && mag[l] > level) l--;
  while (r < mag.length - 1 && r - f < guard && mag[r] > level) r++;
  if (mag[l] > level || mag[r] > level) return 0;
  const left = l + (level - mag[l]) / (mag[l + 1] - mag[l]);
  const right = r - (level - mag[r]) / (mag[r - 1] - mag[r]);
  return (left + right) / 2 - f;
}
