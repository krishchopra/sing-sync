import { BLOCK, Recording } from '../../../src/sync/recording.ts'

export const RATE = 48000

/** Repeatable randomness, so a failure can be reproduced. */
export function random(seed: number): () => number {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647
}

/** A made-up tune: a different note every quarter second, with overtones. */
export function tune(seconds: number, seed = 5, rate = RATE): Float32Array {
  const rnd = random(seed)
  const x = new Float32Array(Math.round(seconds * rate))
  for (let start = 0; start < x.length; start += rate / 4) {
    const f = 220 * 2 ** (Math.floor(rnd() * 24) / 12)
    for (let i = 0; i < rate * 0.3 && start + i < x.length; i++) {
      const t = i / rate
      x[start + i] += 0.2 * Math.exp(-t * 6) * (Math.sin(2 * Math.PI * f * t) + 0.5 * Math.sin(4 * Math.PI * f * t))
    }
  }
  return x
}

/** Records `sound`, where sampleAt gives the position in it for each context time. */
export function record(sound: Float32Array, seconds: number, sampleAt: (t: number) => number): Recording {
  const recording = new Recording()
  for (let frame = 0; frame < seconds * RATE; frame += BLOCK) {
    const block = new Float32Array(BLOCK)
    for (let i = 0; i < BLOCK; i++) {
      const at = sampleAt((frame + i) / RATE) * RATE
      const k = Math.floor(at)
      block[i] = (sound[k] ?? 0) + ((sound[k + 1] ?? 0) - (sound[k] ?? 0)) * (at - k)
    }
    recording.add(frame, block)
  }
  return recording
}
