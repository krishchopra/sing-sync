import { describe, expect, it } from 'vitest'
import { CONFIDENT, decimate, decimation, findSound, slice } from '../../../src/sync/align.ts'
import { mixDuet } from '../../../src/sync/duet.ts'
import { PeerClock } from '../../../src/sync/peerClock.ts'
import { cutTake, TAKE_PAD, TAKE_RATE, type Recording } from '../../../src/sync/recording.ts'
import { HeardSegment, Segment, SongClock } from '../../../src/sync/songClock.ts'
import { random, RATE, record, tune } from './helpers.ts'

const LIMIT = 0.03
const factor = decimation(RATE)
const slow = RATE / factor

/** Runs the same matching the engine does over everything a listener heard. */
function follow(heard: Recording, track: Float32Array, seconds: number, guess: number): HeardSegment {
  const reference = decimate(track, factor)
  const segment = new HeardSegment(0, { at: 0, offset: guess })
  for (let end = 2.5; end < seconds; end += 0.4) {
    const start = Math.round((end - 1.5) * RATE)
    const needle = decimate(heard.read(start, 1.5 * RATE), factor)
    const reach = Math.round((segment.locked ? 0.4 : 1.2) * slow)
    const from = Math.round(segment.songAt(start / RATE) * slow) - reach
    const match = findSound(needle, slice(reference, from, needle.length + 2 * reach), reach)
    if (match && match.confidence >= CONFIDENT) segment.measure(end - 0.75, (from + match.position) / slow - start / RATE)
  }
  return segment
}

/** How late `take` is against the notes it was sung to, in seconds. */
function lateness(take: Float32Array, melody: Float32Array, from: number): number {
  const f = TAKE_RATE / 8000
  const small = decimate(take, f)
  const hay = slice(decimate(melody, factor), Math.round((from - 0.5) * slow), small.length + slow)
  return 0.5 - findSound(small, hay)!.position / 8000
}

describe('singing along from the other side of the world', () => {
  const melody = tune(24)

  for (const [name, delay, voiceLatency] of [
    ['a nearby call with wired headphones', 0.09, 0.03],
    ['opposite sides of the world', 0.38, 0.045],
    ['a bad link with Bluetooth headphones', 0.7, 0.26],
  ] as const) {
    it(`lines the harmony up over ${name}`, () => {
      const heard = record(melody, 20, (t) => t - delay)
      const sung = record(melody, 20, (t) => t - delay - voiceLatency)
      const segment = follow(heard, melody, 20, -delay + 0.2)
      expect(segment.locked).toBe(true)
      const clock = new SongClock()
      clock.push(segment)
      const { audio: take } = cutTake(sung, RATE, clock, voiceLatency, 6, 12)
      expect(Math.abs(lateness(take, melody, 6))).toBeLessThan(0.002)
    })
  }

  it('stays aligned when the network delay changes mid-section', () => {
    // The call buffer grows by 90 ms halfway through.
    const delayAt = (t: number) => (t < 11 ? 0.3 : 0.39)
    const heard = record(melody, 20, (t) => t - delayAt(t))
    const sung = record(melody, 20, (t) => t - 0.05 - delayAt(t - 0.05))
    const clock = new SongClock()
    clock.push(follow(heard, melody, 20, -0.5))
    for (const [from, to] of [[4, 9], [12, 17]]) {
      const { audio: take } = cutTake(sung, RATE, clock, 0.05, from, to)
      expect(Math.abs(lateness(take, melody, from))).toBeLessThan(LIMIT / 3)
    }
  })

  for (const jump of [0.01, 0.045, -0.03]) {
    it(`keeps a held note in tune, without clicks, across a ${jump * 1000} ms change of delay`, () => {
      const pitch = 440
      const recording = record(Float32Array.from({ length: 20 * RATE }, (_, i) => 0.5 * Math.sin((2 * Math.PI * pitch * i) / RATE)), 20, (t) => t)
      const clock = new SongClock()
      clock.push(new Segment(0, [{ at: 0, offset: 0 }, { at: 8, offset: 0 }, { at: 8.4, offset: -jump }]))
      const first = cutTake(recording, RATE, clock, 0, 6 - TAKE_PAD, 8.2 + TAKE_PAD)
      const second = cutTake(recording, RATE, clock, 0, 8.2 - TAKE_PAD, 11 + TAKE_PAD, first.delay)
      const pad = TAKE_PAD * TAKE_RATE
      const whole = [...first.audio.slice(0, -pad), ...second.audio.slice(pad)]
      for (let start = 0; start + 4800 <= whole.length; start += 2400) {
        const ups: number[] = []
        for (let i = start + 1; i < start + 4800; i++) {
          if (whole[i - 1] < 0 && whole[i] >= 0) ups.push(i - whole[i] / (whole[i] - whole[i - 1]))
        }
        const heard = ((ups.length - 1) * TAKE_RATE) / (ups[ups.length - 1] - ups[0])
        expect(Math.abs(1200 * Math.log2(heard / pitch))).toBeLessThan(5)
      }
      const steepest = whole.reduce((most, v, i) => (i ? Math.max(most, Math.abs(v - whole[i - 1])) : 0), 0)
      expect(steepest).toBeLessThan((0.5 * 2 * Math.PI * pitch * 1.1) / TAKE_RATE)
      expect(Math.abs(second.delay - jump)).toBeLessThan(0.0075)
    })
  }

  it('puts both voices within 30 ms of the track in the duet', () => {
    const lead = tune(24, 21)
    const harmony = tune(24, 42)
    const leaderClock = new SongClock()
    leaderClock.push(new Segment(0, [{ at: 0, offset: -1 }]))
    const listenerClock = new SongClock()
    listenerClock.push(follow(record(melody, 20, (t) => t - 1.45), melody, 20, -1.2))
    const specs = [
      { singer: 'A' as const, sectionId: 'c', from: 5, to: 11 },
      { singer: 'B' as const, sectionId: 'c', from: 5, to: 11 },
    ]
    const takes = new Map([
      [0, cutTake(record(lead, 20, (t) => t - 1 - 0.04), RATE, leaderClock, 0.04, 5 - TAKE_PAD, 11 + TAKE_PAD).audio as Float32Array],
      [1, cutTake(record(harmony, 20, (t) => t - 1.45 - 0.2), RATE, listenerClock, 0.2, 5 - TAKE_PAD, 11 + TAKE_PAD).audio as Float32Array],
    ])
    const [mixed] = mixDuet([melody], RATE, specs, takes)
    const heard = decimate(mixed.slice(5.5 * RATE, 10.5 * RATE), factor)
    for (const part of [melody, lead, harmony]) {
      const match = findSound(heard, slice(decimate(part, factor), 5 * slow, 6 * slow))!
      expect(match.confidence).toBeGreaterThan(CONFIDENT)
      expect(Math.abs(match.position / slow - 0.5)).toBeLessThan(LIMIT)
    }
  })

  it('would fail without latency compensation', () => {
    const clock = new SongClock()
    clock.push(new Segment(0, [{ at: 0, offset: 0 }]))
    const { audio: take } = cutTake(record(melody, 20, (t) => t - 0.2), RATE, clock, 0, 6, 12)
    expect(lateness(take, melody, 6)).toBeCloseTo(0.2, 2)
  })
})

describe('song clock', () => {
  it('converts both ways across a slowed bridge and a handover', () => {
    const clock = new SongClock()
    clock.push(new Segment(0, [{ at: 0, offset: -2 }]))
    clock.push(new Segment(10, [{ at: 10, offset: -2 }, { at: 13.6, offset: -2.6 }]))
    clock.push(new HeardSegment(13.6, { at: 13.6, offset: -2.6 }))
    for (const at of [1, 9.9, 10.5, 13, 13.7, 20]) expect(clock.contextAt(clock.songAt(at)!)).toBeCloseTo(at, 5)
    expect(clock.songAt(13.6)).toBeCloseTo(11)
  })

  it('ignores one stray reading but follows a repeated one', () => {
    const s = new HeardSegment(0, { at: 0, offset: -0.5 })
    s.measure(1, -0.4)
    s.measure(1.4, -0.4)
    expect(s.offsetAt(2)).toBeCloseTo(-0.4)
    s.measure(3, -0.9)
    s.measure(3.4, -0.4)
    expect(s.offsetAt(3.4)).toBeCloseTo(-0.4)
    s.measure(5, -0.45)
    s.measure(5.4, -0.45)
    expect(s.offsetAt(4)).toBeCloseTo(-0.4)
    expect(s.offsetAt(6)).toBeCloseTo(-0.45)
  })
})

describe('peer clock', () => {
  it('finds a two-second clock difference through heavy jitter', () => {
    const clock = new PeerClock()
    const rnd = random(4)
    for (let i = 0; i < 30; i++) {
      const out = 0.12 + rnd() * 0.15
      const back = 0.12 + rnd() * 0.15
      clock.add(i, i + out + 2, i + out + back)
    }
    expect(clock.roundTrip).toBeLessThan(0.32)
    expect(Math.abs(clock.toMine(102)! - 100)).toBeLessThan(0.03)
  })
})
