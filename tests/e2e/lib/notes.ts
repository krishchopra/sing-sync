/**
 * The code everything is measured with. The backing track, singer A and singer B each
 * own five pitches and step through them one per beat. A note therefore says who made it
 * and which beat (mod 5) it was sung for, so a harmony replayed from an earlier chorus
 * can be told apart from one sung live.
 *
 * Pitches are 50 Hz apart to be orthogonal over the singer's 20 ms listening window, and
 * span less than an octave so distortion harmonics cannot fake another note.
 */
export type Source = 'track' | 'A' | 'B';
export const SOURCES: Source[] = ['track', 'A', 'B'];
export const CYCLE = 5;
export const NOTE_SEC = 0.12;
export const RAMP_SEC = 0.004;

export function pitch(source: Source, beat: number): number {
  const slot = ((beat % CYCLE) + CYCLE) % CYCLE;
  return 800 + 50 * (SOURCES.indexOf(source) * CYCLE + slot);
}

/** Adds one note to `out`, starting at `startSec`. */
export function addNote(out: Float32Array, rate: number, startSec: number, hz: number, gain: number): void {
  const first = Math.ceil(startSec * rate);
  const last = Math.floor((startSec + NOTE_SEC) * rate);
  for (let i = Math.max(0, first); i <= last && i < out.length; i++) {
    const t = i / rate - startSec;
    const env = Math.min(1, t / RAMP_SEC, (NOTE_SEC - t) / RAMP_SEC);
    out[i] += gain * env * Math.sin(2 * Math.PI * hz * t);
  }
}

/** A melody that never repeats, well above the measured pitches. Real music varies; apps may rely on that to find their place. */
const melody = (beat: number) => 1800 + 50 * ((beat * beat * 7 + beat * 13 + ((beat * 2654435761) >>> 27)) % 31);

/** One note per beat for `beats` beats, plus the melody; beat 0 is at `leadInSec`. */
export function renderTrack(rate: number, beats: number, beatSec: number, leadInSec = 0, gain = 0.25): Float32Array {
  const out = new Float32Array(Math.ceil((leadInSec + beats * beatSec + 0.5) * rate));
  for (let k = 0; k < beats; k++) {
    addNote(out, rate, leadInSec + k * beatSec, pitch('track', k), gain);
    for (let half = 0; half < 2; half++) addNote(out, rate, leadInSec + (k + half / 2) * beatSec, melody(2 * k + half), gain * 0.6);
  }
  return out;
}

export function toWav(samples: Float32Array, rate: number): Buffer {
  const b = Buffer.alloc(44 + samples.length * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + samples.length * 2, 4); b.write('WAVEfmt ', 8);
  b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34);
  b.write('data', 36); b.writeUInt32LE(samples.length * 2, 40);
  for (let i = 0; i < samples.length; i++) b.writeInt16LE(Math.round(Math.max(-1, Math.min(1, samples[i])) * 32767), 44 + i * 2);
  return b;
}
