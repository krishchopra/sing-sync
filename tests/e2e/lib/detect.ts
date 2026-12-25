import { CYCLE, NOTE_SEC, pitch, SOURCES } from './notes.ts';
import type { Source } from './notes.ts';

export interface Heard { source: Source; slot: number; at: number; level: number }

/**
 * Finds every note in a recording and when it started, in seconds from the first sample.
 * Correlates with each pitch over exactly one note length: the magnitude peaks where the
 * window lines up with the note, wherever its phase or volume ended up.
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
    const mag = new Float64Array(frames);
    for (let f = 0; f < frames; f++) {
      const a = f * hop;
      mag[f] = (2 / win) * Math.hypot(re[a + win] - re[a], im[a + win] - im[a]);
    }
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
  // Leakage from a loud note into a neighbouring pitch is far quieter than the note itself.
  return heard.filter((h) => !heard.some((o) => o !== h && Math.abs(o.at - h.at) < NOTE_SEC && o.level > h.level * 8));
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
