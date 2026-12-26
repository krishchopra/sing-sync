import type { LyricLine, Section, Song } from '../shared/song.ts'

/**
 * A harmony recorded over chorus 1 is replayed over chorus 2, so chorus 2's start must match
 * the music far more closely than anyone can tap it. This finds the exact spot by comparing
 * the backing track with itself, and drops the repeat if the music isn't really the same.
 */
const RATE = 4000
const SEARCH_MS = 700
const MAX_COMPARE_MS = 15_000
const MIN_MATCH = 0.45

export function toMono(channels: Float32Array[], sampleRate: number): Float32Array {
  const step = sampleRate / RATE
  const out = new Float32Array(Math.floor(channels[0].length / step))
  for (let i = 0; i < out.length; i++) {
    const from = Math.floor(i * step)
    const to = Math.max(from + 1, Math.floor((i + 1) * step))
    let sum = 0
    for (const c of channels) for (let j = from; j < to; j++) sum += c[j]
    out[i] = sum / (channels.length * (to - from))
  }
  return out
}

function correlate(pcm: Float32Array, a: number, b: number, n: number, stride: number): number {
  let ab = 0, aa = 0, bb = 0
  for (let i = 0; i < n; i += stride) {
    const x = pcm[a + i], y = pcm[b + i]
    ab += x * y
    aa += x * x
    bb += y * y
  }
  return aa && bb ? ab / Math.sqrt(aa * bb) : 0
}

/** Best start for `copy` so it lines up with `original`, or null if the music differs. */
export function findRepeat(pcm: Float32Array, originalMs: number, guessMs: number, lengthMs: number): { startMs: number; match: number } | null {
  const at = (ms: number) => Math.round((ms * RATE) / 1000)
  const a = at(originalMs)
  const n = Math.min(at(Math.min(lengthMs, MAX_COMPARE_MS)), pcm.length - a)
  if (n < RATE) return null
  let best = { start: -1, match: -1 }
  const search = at(SEARCH_MS)
  // A coarse look with few samples, then every sample around the best candidates.
  const coarse: { start: number; match: number }[] = []
  for (let lag = -search; lag <= search; lag++) {
    const b = at(guessMs) + lag
    if (b < 0 || b + n > pcm.length) continue
    coarse.push({ start: b, match: correlate(pcm, a, b, n, 13) })
  }
  coarse.sort((x, y) => y.match - x.match)
  for (const c of coarse.slice(0, 12)) {
    const match = correlate(pcm, a, c.start, n, 1)
    if (match > best.match) best = { start: c.start, match }
  }
  return best.match >= MIN_MATCH ? { startMs: (best.start * 1000) / RATE, match: best.match } : null
}

export function alignRepeats(song: Song, pcm: Float32Array): Song {
  const done: Section[] = []
  let lines = song.lines
  for (const s of song.sections) {
    const first = done.find((x) => x.id === s.repeatOf)
    if (!first) {
      const { repeatOf: _none, ...rest } = s
      done.push(rest)
      continue
    }
    const length = first.endMs - first.startMs
    const found = findRepeat(pcm, first.startMs, s.startMs, length)
    if (!found) {
      const { repeatOf: _different, ...rest } = s
      done.push(rest)
      continue
    }
    // Same words over the same music, so the repeat takes its line timing from the original.
    const inside = (x: Section) => (l: LyricLine) => l.startMs >= x.startMs && l.startMs < x.endMs
    const original = lines.filter(inside(first))
    const copies = lines.filter(inside(s))
    if (original.length === copies.length) {
      const shift = found.startMs - first.startMs
      const moved = new Map(copies.map((l, i) => [l, { ...l, startMs: original[i].startMs + shift, endMs: original[i].endMs + shift }]))
      lines = lines.map((l) => moved.get(l) ?? l)
    }
    const previousEnd = done.at(-1)?.endMs ?? 0
    if (previousEnd > found.startMs) done[done.length - 1] = { ...done.at(-1)!, endMs: found.startMs }
    done.push({ ...s, startMs: found.startMs, endMs: found.startMs + length })
  }
  done.forEach((s, i) => {
    const next = done[i + 1]
    if (next && s.endMs > next.startMs) s.endMs = next.startMs
  })
  return { ...song, lines, sections: done }
}
