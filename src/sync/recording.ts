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

export interface Cut {
  audio: Float32Array<ArrayBuffer>
  /** Where in the recording the end of this cut came from, for a following cut to carry on from. */
  delay: number
}

const BLOCK_TIME = 0.01
/** Small corrections are left alone: nobody hears 7 ms, and every correction is an edit to a voice. */
const TOLERANCE = 0.007
const CROSSFADE = 0.02
/** Room for a correction to wait for a breath or a gap between notes. */
const PATIENCE = 0.2
/** A correction may land this far off its target to meet the voice's own wave. */
const MATCH = 0.005

/**
 * Cuts [from, to) of song time out of a recording.
 *
 * A singer reacts to what reaches their ears, and the recording gets it after their microphone's delay,
 * so the note they sang on a beat sits `voiceLatency` (output + input) later than that beat was played.
 *
 * When the network delay changed while they sang, the voice has to move. It is never sped up or slowed
 * down to get there, since that would put the note out of tune. It moves in one short crossfade instead.
 */
export function cutTake(
  recording: Recording,
  sampleRate: number,
  clock: SongClock,
  voiceLatency: number,
  from: number,
  to: number,
  carriedDelay?: number,
): Cut {
  const audio = new Float32Array(Math.max(0, Math.round((to - from) * TAKE_RATE)))
  const table = sincTable(Math.min(1, TAKE_RATE / sampleRate) * 0.94)
  const step = sampleRate / TAKE_RATE
  const block = Math.round(BLOCK_TIME * TAKE_RATE)
  const fadeLength = Math.round(CROSSFADE * TAKE_RATE)
  // The ends overlap the neighbouring cuts, so both must hold the same sound there.
  const guard = Math.ceil((TAKE_PAD * 2) / BLOCK_TIME) * block

  /** Seconds between a song position and the recorded moment that belongs to it. */
  const wanted = (i: number) => {
    const song = from + i / TAKE_RATE
    return (clock.contextAt(song) ?? 0) + voiceLatency - song
  }
  const render = (first: number, length: number, delay: number): Float32Array => {
    const out = new Float32Array(length)
    const start = (from + first / TAKE_RATE + delay) * sampleRate
    const base = Math.floor(start) - TAPS
    const x = recording.read(base, Math.ceil(length * step) + TAPS * 2 + 2)
    for (let i = 0; i < length; i++) {
      const at = start + i * step - base
      const whole = Math.floor(at)
      const row = Math.round((at - whole) * PHASES) * TAPS * 2
      let sum = 0
      for (let k = 0; k < TAPS * 2; k++) sum += x[whole - TAPS + 1 + k] * table[row + k]
      out[i] = sum
    }
    return out
  }
  const quietest = (first: number): number => {
    let best = first
    let least = Infinity
    const last = Math.min(first + PATIENCE * TAKE_RATE, audio.length - guard - fadeLength)
    for (let i = first; i <= last; i += block) {
      const level = render(i, fadeLength, delay).reduce((n, v) => n + v * v, 0)
      if (level < least * 0.5) {
        least = level
        best = i
      }
    }
    return best
  }
  /** The delay near `target` whose sound best continues the current one. */
  const matching = (at: number, target: number): number => {
    const old = render(at, fadeLength, delay)
    const reach = Math.round(MATCH * TAKE_RATE)
    const near = render(at - reach, fadeLength + reach * 2, target)
    let best = 0
    let bestScore = -Infinity
    for (let d = -reach; d <= reach; d++) {
      let dot = 0
      let energy = 1e-9
      for (let i = 0; i < fadeLength; i++) {
        const v = near[reach + d + i]
        dot += v * old[i]
        energy += v * v
      }
      // Leans gently towards the target when several places fit equally well.
      const score = (dot / Math.sqrt(energy)) * (1 - (0.1 * Math.abs(d)) / reach)
      if (score > bestScore) {
        bestScore = score
        best = d
      }
    }
    return target + best / TAKE_RATE
  }

  let delay = carriedDelay ?? wanted(0)
  let i = 0
  while (i < audio.length) {
    const canMove = i >= guard && i + fadeLength <= audio.length - guard
    if (!canMove || Math.abs(wanted(i) - delay) <= TOLERANCE) {
      const length = Math.min(block, audio.length - i)
      audio.set(render(i, length, delay), i)
      i += length
      continue
    }
    const at = quietest(i)
    if (at > i) audio.set(render(i, at - i, delay), i)
    const next = matching(at, wanted(at))
    const a = render(at, fadeLength, delay)
    const b = render(at, fadeLength, next)
    for (let k = 0; k < fadeLength; k++) {
      const mix = (k + 0.5) / fadeLength
      audio[at + k] = a[k] * (1 - mix) + b[k] * mix
    }
    delay = next
    i = at + fadeLength
  }
  return { audio, delay }
}
