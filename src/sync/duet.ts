import type { TakeSpec } from './plan.ts'
import { TAKE_PAD, TAKE_RATE } from './recording.ts'

const FADE = 0.015

function loudness(x: Float32Array): number {
  // Average over the parts with sound in them, so a take with long rests is not judged quiet.
  const size = 1600
  const levels: number[] = []
  for (let i = 0; i + size <= x.length; i += size) {
    let sum = 0
    for (let j = i; j < i + size; j++) sum += x[j] * x[j]
    levels.push(sum / size)
  }
  const top = Math.max(0, ...levels)
  const active = levels.filter((l) => l > top / 100)
  return active.length ? Math.sqrt(active.reduce((a, b) => a + b, 0) / active.length) : 0
}

/** Lays both singers' takes over the track. Everything is already in song time, so they simply add up. */
export function mixDuet(
  track: Float32Array[],
  sampleRate: number,
  specs: TakeSpec[],
  takes: Map<number, Float32Array>,
): Float32Array<ArrayBuffer>[] {
  const left = new Float32Array(track[0])
  const right = new Float32Array(track[1] ?? track[0])
  const target = Math.max(0.05, loudness(track[0]))

  for (const singer of ['A', 'B'] as const) {
    const mine = specs.flatMap((spec, i) => {
      const audio = spec.singer === singer ? takes.get(i) : undefined
      return audio ? [{ spec, audio }] : []
    })
    const level = Math.max(0, ...mine.map((t) => loudness(t.audio)))
    if (level < 0.0005) continue
    const gain = Math.min(8, target / level)
    // A little apart, like two people on a stage.
    const [gl, gr] = singer === 'A' ? [gain, gain * 0.8] : [gain * 0.8, gain]
    for (const { spec, audio } of mine) {
      const joinsBefore = mine.some((t) => t.spec !== spec && Math.abs(t.spec.to - spec.from) < 1e-6)
      const joinsAfter = mine.some((t) => t.spec !== spec && Math.abs(t.spec.from - spec.to) < 1e-6)
      const first = Math.ceil(spec.from * sampleRate)
      const last = Math.min(left.length, Math.floor(spec.to * sampleRate))
      for (let i = first; i < last; i++) {
        const t = i / sampleRate
        const at = (t - spec.from + TAKE_PAD) * TAKE_RATE
        const k = Math.floor(at)
        let v = (audio[k] ?? 0) + ((audio[k + 1] ?? 0) - (audio[k] ?? 0)) * (at - k)
        if (!joinsBefore) v *= Math.min(1, (t - spec.from) / FADE)
        if (!joinsAfter) v *= Math.min(1, (spec.to - t) / FADE)
        left[i] += v * gl
        right[i] += v * gr
      }
    }
  }
  let peak = 0
  for (const c of [left, right]) for (const v of c) peak = Math.max(peak, Math.abs(v))
  if (peak > 0.95) for (const c of [left, right]) for (let i = 0; i < c.length; i++) c[i] *= 0.95 / peak
  return [left, right]
}
