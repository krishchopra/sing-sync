import { CYCLE } from './notes.ts';
import type { Source } from './notes.ts';
import type { Heard } from './detect.ts';

export interface Alignment {
  /** Signed offset of each matched pair in ms; positive means `voice` is late. */
  offsets: number[];
  /** Reference notes that had no matching voice note. */
  missing: number;
  median: number;
  /** 95th percentile of the absolute offset. */
  p95: number;
  worst: number;
}

/**
 * Pairs each `reference` note with the `voice` note sung for the same beat.
 * `replayShift` is how many beats earlier the voice was originally sung (0 = live).
 * The search spans two beats either way, so a voice that is a whole beat out is reported
 * as a large error, not silently matched to the neighbouring beat.
 */
export function align(
  heard: Heard[], voice: Source, reference: Source,
  opts: { beatSec: number; from?: number; to?: number; replayShift?: number },
): Alignment {
  const { beatSec, from = -Infinity, to = Infinity, replayShift = 0 } = opts;
  const voices = heard.filter((h) => h.source === voice);
  const offsets: number[] = [];
  let missing = 0;
  for (const r of heard) {
    if (r.source !== reference || r.at < from || r.at >= to) continue;
    const slot = (((r.slot - replayShift) % CYCLE) + CYCLE) % CYCLE;
    let best = Infinity;
    for (const v of voices) if (v.slot === slot && Math.abs(v.at - r.at) < Math.abs(best)) best = v.at - r.at;
    if (Math.abs(best) > 2.4 * beatSec) missing++;
    else offsets.push(best * 1000);
  }
  const sorted = [...offsets].sort((a, b) => a - b);
  const abs = offsets.map(Math.abs).sort((a, b) => a - b);
  const at = (xs: number[], q: number) => (xs.length ? xs[Math.min(xs.length - 1, Math.floor(q * xs.length))] : NaN);
  return { offsets, missing, median: at(sorted, 0.5), p95: at(abs, 0.95), worst: at(abs, 1) };
}

export function describe(a: Alignment): string {
  return `median ${a.median.toFixed(1)} ms, p95 ${a.p95.toFixed(1)} ms, worst ${a.worst.toFixed(1)} ms, ${a.offsets.length} notes, ${a.missing} missing`;
}
