import { describe, expect, it } from 'vitest'
import { CONFIDENT, decimate, decimation, findSound, slice } from '../../../src/sync/align.ts'
import { stretch } from '../../../src/sync/stretch.ts'
import { random, RATE, tune } from './helpers.ts'

const factor = decimation(RATE)
const slow = RATE / factor

describe('finding the heard moment in the track', () => {
  const track = tune(20)
  const small = decimate(track, factor)

  it('is within a millisecond under a louder, in-tune voice and noise', () => {
    const rnd = random(9)
    const voice = tune(20, 77)
    for (const at of [3.217, 8.004, 14.9]) {
      const from = Math.round(at * RATE)
      const heard = slice(track, from, RATE * 1.5).map((v, i) => v * 0.7 + voice[from + i] * 1.5 + (rnd() - 0.5) * 0.02)
      const match = findSound(decimate(heard, factor), slice(small, Math.round((at - 1.3) * slow), slow * 4))!
      const found = Math.round((at - 1.3) * slow) / slow + match.position / slow
      expect(Math.abs(found - at)).toBeLessThan(0.001)
      expect(match.confidence).toBeGreaterThan(CONFIDENT)
    }
  })

  it('is not confident about unrelated sound, and gives up on silence', () => {
    const wrong = decimate(tune(1.5, 1234), factor)
    expect(findSound(wrong, small.subarray(0, slow * 4))!.confidence).toBeLessThan(CONFIDENT)
    expect(findSound(new Float32Array(8000), small)).toBeNull()
  })

  it('picks the nearest repeat of a loop', () => {
    const loop = tune(1, 3)
    const looped = new Float32Array(RATE * 6)
    for (let i = 0; i < 6; i++) looped.set(loop, i * RATE)
    const hay = decimate(looped, factor)
    const match = findSound(slice(hay, 2 * slow, 1.5 * slow), hay, 2.1 * slow)!
    expect(match.position / slow).toBeCloseTo(2, 3)
  })
})

describe('slowing the music', () => {
  it('has the exact length, keeps the pitch and starts without a seam', () => {
    const tone = Float32Array.from({ length: RATE * 2 }, (_, i) => Math.sin((2 * Math.PI * 440 * i) / RATE))
    const [out] = stretch([tone], 1.2, RATE * 2)
    expect(out).toHaveLength(RATE * 2)
    let crossings = 0
    for (let i = RATE / 2; i < RATE * 1.5; i++) if (out[i - 1] < 0 && out[i] >= 0) crossings++
    expect(Math.abs(crossings - 440)).toBeLessThan(5)
    for (let i = 0; i < 1000; i++) expect(out[i]).toBeCloseTo(tone[i], 5)
  })
})
