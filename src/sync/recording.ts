import type { SongClock } from './songClock.ts'

/** Frames per block. The capture worklet posts blocks that start on a multiple of this. */
export const BLOCK = 2048

/** Audio addressed by AudioContext frame number. Missing parts read as silence. */
export class Recording {
  private blocks = new Map<number, Float32Array>()
  /** One past the last frame received. */
  end = 0

  add(frame: number, samples: Float32Array): void {
    this.blocks.set(frame / BLOCK, samples)
    this.end = Math.max(this.end, frame + samples.length)
  }

  read(from: number, length: number): Float32Array {
    const out = new Float32Array(length)
    for (let b = Math.floor(from / BLOCK); b * BLOCK < from + length; b++) {
      const block = this.blocks.get(b)
      if (!block) continue
      const start = b * BLOCK - from
      const skip = Math.max(0, -start)
      const count = Math.min(BLOCK, length - start)
      if (count > skip) out.set(block.subarray(skip, count), start + skip)
    }
    return out
  }

  dropBefore(frame: number): void {
    for (const b of this.blocks.keys()) if ((b + 1) * BLOCK <= frame) this.blocks.delete(b)
  }
}

const TAPS = 12
const PHASES = 256

function sincTable(cutoff: number): Float32Array {
  const table = new Float32Array((PHASES + 1) * TAPS * 2)
  for (let p = 0; p <= PHASES; p++) {
    let sum = 0
    const row = p * TAPS * 2
    for (let k = 0; k < TAPS * 2; k++) {
      const x = k - TAPS + 1 - p / PHASES
      const window = Math.max(0, Math.cos((Math.PI * x) / (2 * TAPS))) ** 2
      const sinc = x === 0 ? 1 : Math.sin(Math.PI * x * cutoff) / (Math.PI * x * cutoff)
      sum += table[row + k] = sinc * window
    }
    for (let k = 0; k < TAPS * 2; k++) table[row + k] /= sum
  }
  return table
}

/** Rate at which takes are stored and sent, whatever the device uses. */
export const TAKE_RATE = 48000
/** Seconds of extra sound kept on both ends of every take, so that neighbours can blend. */
export const TAKE_PAD = 0.02

/**
 * Cuts [from, to) of song time out of a recording.
 *
 * A singer reacts to what reaches their ears, and the recording gets it after their microphone's delay,
 * so the note they sang on a beat sits `voiceLatency` (output + input) later than that beat was played.
 */
export function cutTake(
  recording: Recording,
  sampleRate: number,
  clock: SongClock,
  voiceLatency: number,
  from: number,
  to: number,
): Float32Array<ArrayBuffer> {
  const out = new Float32Array(Math.max(0, Math.round((to - from) * TAKE_RATE)))
  const table = sincTable(Math.min(1, TAKE_RATE / sampleRate) * 0.94)
  const step = 64
  const frameAt = (i: number) => ((clock.contextAt(from + i / TAKE_RATE) ?? 0) + voiceLatency) * sampleRate
  const nominal = sampleRate / TAKE_RATE
  let a = frameAt(0)
  for (let i = 0; i < out.length; i += step) {
    const b = frameAt(i + step)
    // Between segments the mapping may jump; do not smear a jump across the step.
    const bend = (b - a) / step
    const rate = Math.abs(bend - nominal) < nominal * 0.5 ? bend : nominal
    const base = Math.floor(a) - TAPS
    const x = recording.read(base, Math.ceil(step * nominal * 1.5) + TAPS * 2 + 2)
    for (let j = 0; j < step && i + j < out.length; j++) {
      const at = a + j * rate - base
      const whole = Math.floor(at)
      const row = Math.round((at - whole) * PHASES) * TAPS * 2
      let sum = 0
      for (let k = 0; k < TAPS * 2; k++) sum += x[whole - TAPS + 1 + k] * table[row + k]
      out[i + j] = sum
    }
    a = b
  }
  return out
}
