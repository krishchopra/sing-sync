// Writes the two bundled backing tracks and the demo song's timing. Needs ffmpeg for the MP3.
// "My Bonnie Lies over the Ocean" is a traditional song in the public domain; this arrangement is synthesized here.
import { execFileSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'

const RATE = 44100
const OUT = new URL('../public/songs/', import.meta.url).pathname
mkdirSync(OUT, { recursive: true })

function writeWav(path, channels) {
  const frames = channels[0].length
  const buf = Buffer.alloc(44 + frames * channels.length * 2)
  buf.write('RIFF', 0); buf.writeUInt32LE(buf.length - 8, 4); buf.write('WAVEfmt ', 8)
  buf.writeUInt32LE(16, 16); buf.writeUInt16LE(1, 20); buf.writeUInt16LE(channels.length, 22)
  buf.writeUInt32LE(RATE, 24); buf.writeUInt32LE(RATE * channels.length * 2, 28)
  buf.writeUInt16LE(channels.length * 2, 32); buf.writeUInt16LE(16, 34)
  buf.write('data', 36); buf.writeUInt32LE(buf.length - 44, 40)
  let o = 44
  for (let i = 0; i < frames; i++)
    for (const c of channels) { buf.writeInt16LE(Math.round(Math.max(-1, Math.min(1, c[i])) * 32767), o); o += 2 }
  writeFileSync(path, buf)
}

// ---------------------------------------------------------------- sync-test: 120 bpm clicks, 46 s
{
  const pcm = new Float32Array(46 * RATE)
  for (let beat = 0; beat < 92; beat++) {
    const start = beat * 0.5 * RATE
    const f = beat % 4 === 0 ? 1760 : 880
    for (let i = 0; i < 0.04 * RATE; i++) pcm[start + i] += 0.6 * Math.exp(-i / (0.008 * RATE)) * Math.sin((2 * Math.PI * f * i) / RATE)
  }
  writeWav(OUT + 'sync-test.wav', [pcm])
}

// ---------------------------------------------------------------- My Bonnie
const BEAT = 60 / 126
const BAR = BEAT * 3
const NOTE = { C: 0, 'C#': 1, D: 2, 'D#': 3, E: 4, F: 5, 'F#': 6, G: 7, 'G#': 8, A: 9, 'A#': 10, B: 11 }
const midi = (n) => NOTE[n.slice(0, -1)] + 12 * (Number(n.at(-1)) + 1)
const hz = (m) => 440 * 2 ** ((m - 69) / 12)

const CHORDS = {
  G: ['G2', 'B3', 'D4', 'G4'], C: ['C3', 'C4', 'E4', 'G4'], D7: ['D3', 'C4', 'D4', 'F#4'],
  Em: ['E2', 'B3', 'E4', 'G4'], Am: ['A2', 'C4', 'E4', 'A4'], A7: ['A2', 'C#4', 'E4', 'G4'],
}
const VERSE_CHORDS = 'G C G G Em A7 D7 D7 G C G G Am D7 G G'.split(' ')
const CHORUS_CHORDS = 'G G C Am D7 D7 G G G G C Am D7 D7 G G'.split(' ')
// [bar, beat, length in beats, note]; bar -1 beat 2 is the pickup.
const verseEnd = [[12, 0, 1, 'E4'], [12, 1, 1, 'A4'], [12, 2, 1, 'G4'], [13, 0, 1, 'F#4'], [13, 1, 1, 'E4'], [13, 2, 1, 'F#4'], [14, 0, 3, 'G4']]
const ocean = (b) => [[b - 1, 2, 1, 'D4'], [b, 0, 1, 'B4'], [b, 1, 1, 'A4'], [b, 2, 1, 'G4'], [b + 1, 0, 1, 'A4'], [b + 1, 1, 1, 'G4'], [b + 1, 2, 1, 'E4'], [b + 2, 0, 1, 'D4'], [b + 2, 1, 3, 'B3']]
const VERSE = [...ocean(0),
  [3, 2, 1, 'D4'], [4, 0, 1, 'B4'], [4, 1, 1, 'A4'], [4, 2, 1, 'G4'], [5, 0, 1, 'G4'], [5, 1, 1, 'F#4'], [5, 2, 1, 'G4'], [6, 0, 4, 'A4'],
  ...ocean(8), [11, 2, 1, 'D4'], ...verseEnd]
const CHORUS = [
  [0, 0, 3, 'D4'], [1, 0, 3, 'G4'], [2, 0, 3, 'E4'], [3, 0, 2, 'A4'], [3, 2, 1, 'A4'],
  [4, 0, 1, 'F#4'], [4, 1, 1, 'F#4'], [4, 2, 1, 'F#4'], [5, 0, 1, 'F#4'], [5, 1, 1, 'E4'], [5, 2, 1, 'F#4'], [6, 0, 2, 'G4'], [6, 2, 1, 'A4'], [7, 0, 3, 'B4'],
  [8, 0, 3, 'D4'], [9, 0, 3, 'G4'], [10, 0, 3, 'E4'], [11, 0, 2, 'A4'], [11, 2, 1, 'G4'],
  [12, 0, 1, 'F#4'], [12, 1, 1, 'F#4'], [12, 2, 1, 'F#4'], [13, 0, 1, 'F#4'], [13, 1, 1, 'E4'], [13, 2, 1, 'F#4'], [14, 0, 3, 'G4']]

const verseLines = (a, b, c, d) => [[-1 / 3, 3, a], [3 + 2 / 3, 7.4, b], [7 + 2 / 3, 11, c], [11 + 2 / 3, 15, d]]
const chorusLines = [
  [0, 3.6, 'Bring back, bring back,'], [3 + 2 / 3, 7.9, 'O bring back my Bonnie to me, to me'],
  [8, 11.6, 'Bring back, bring back,'], [11 + 2 / 3, 15, 'O bring back my Bonnie to me']]

// Every section is 16 bars. Before a new singer leads there are extra bars of music to hide the handover.
const plan = [
  { id: 'verse-1', name: 'Verse 1', part: 'A', gap: 4, chords: VERSE_CHORDS, tune: VERSE,
    lines: verseLines('My Bonnie lies over the ocean', 'My Bonnie lies over the sea', 'My Bonnie lies over the ocean', 'O bring back my Bonnie to me') },
  { id: 'chorus-1', name: 'Chorus', part: 'together', gap: 0, chords: CHORUS_CHORDS, tune: CHORUS, lines: chorusLines },
  { id: 'verse-2', name: 'Verse 2', part: 'B', gap: 2, chords: VERSE_CHORDS, tune: VERSE,
    lines: verseLines('O blow ye winds over the ocean', 'O blow ye winds over the sea', 'O blow ye winds over the ocean', 'And bring back my Bonnie to me') },
  { id: 'chorus-2', name: 'Chorus', part: 'together', gap: 0, repeatOf: 'chorus-1', chords: CHORUS_CHORDS, tune: CHORUS, lines: chorusLines },
  { id: 'verse-3', name: 'Last verse', part: 'together', leader: 'A', gap: 2, chords: VERSE_CHORDS, tune: VERSE,
    lines: verseLines('The winds have blown over the ocean', 'The winds have blown over the sea', 'The winds have blown over the ocean', 'And brought back my Bonnie to me') },
  { id: 'chorus-3', name: 'Last chorus', part: 'together', gap: 0, repeatOf: 'chorus-1', chords: CHORUS_CHORDS, tune: CHORUS, lines: chorusLines },
]
const bars = plan.reduce((n, s) => n + s.gap + 16, 0) + 2
const total = Math.ceil((bars * BAR + 2.5) * RATE)
const L = new Float32Array(total), R = new Float32Array(total)

function add(t, sec, gain, pan, fn) {
  const s = Math.round(t * RATE), n = Math.min(Math.round(sec * RATE), total - s)
  const l = gain * Math.cos(((pan + 1) * Math.PI) / 4), r = gain * Math.sin(((pan + 1) * Math.PI) / 4)
  for (let i = 0; i < n; i++) { const v = fn(i / RATE); L[s + i] += v * l; R[s + i] += v * r }
}
const S = (f, t) => Math.sin(2 * Math.PI * f * t)
const piano = (t, len, m, gain, pan) => {
  const f = hz(m)
  add(t, len * 1.5 + 0.5, gain, pan, (x) => {
    const env = Math.min(1, x / 0.004) * Math.exp((-x * (1.1 + f / 500)) / 1) * (x > len ? Math.exp(-(x - len) * 9) : 1)
    return env * (S(f, x) + 0.45 * Math.exp(-x * 3) * S(2.001 * f, x) + 0.2 * Math.exp(-x * 6) * S(3.003 * f, x) + 0.1 * Math.exp(-x * 14) * S(7 * f, x))
  })
}
const bass = (t, len, m) => add(t, len + 0.1, 0.27, 0, (x) => Math.min(1, x / 0.01) * Math.exp(-x * 1.3) * (x > len ? Math.exp(-(x - len) * 40) : 1) * (S(hz(m), x) + 0.35 * S(2 * hz(m), x)))
const lead = (t, len, m) => add(t, len + 0.25, 0.085, 0.15, (x) => {
  const f = hz(m + 12)
  return Math.min(1, x / 0.03) * (x > len ? Math.exp(-(x - len) * 18) : 1) * (S(f, x + 0.0009 * Math.min(1, x * 2) * S(5, x)) + 0.18 * S(2 * f, x))
})
let seed = 7
const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1
const brush = (t, g) => { let last = 0; add(t, 0.12, g, -0.25, (x) => { const n = noise(); const hp = n - last; last = n; return Math.min(1, x / 0.006) * Math.exp(-x * 38) * hp }) }
const pad = (t, m) => add(t, BAR + 0.35, 0.028, 0.45, (x) => Math.min(1, x / 0.25) * Math.min(1, Math.max(0, (BAR + 0.35 - x) / 0.35)) * (S(hz(m) * 1.002, x) + S(hz(m) * 0.998, x)))

function playBar(bar, chord, full) {
  const t = bar * BAR, [b, ...rest] = CHORDS[chord].map(midi)
  bass(t, BEAT * 2.6, b)
  for (const beat of [1, 2]) rest.forEach((m, i) => piano(t + beat * BEAT + i * 0.008, BEAT * 0.75, m, 0.075, -0.35 + i * 0.15))
  piano(t, BEAT * 1.6, b + 12, 0.1, -0.3)
  brush(t + BEAT, 0.05); brush(t + 2 * BEAT, 0.05)
  if (full) { rest.forEach((m) => pad(t, m)); brush(t + 2.5 * BEAT, 0.025) }
}

const lines = [], sections = []
let bar = 0
const ms = (b) => Math.round(b * BAR * 1000)
for (const s of plan) {
  const fill = ['G', 'C', 'Am', 'D7'].slice(-s.gap)
  for (let i = 0; i < s.gap; i++) {
    playBar(bar + i, fill[i], false)
    if (s.gap === 4) VERSE.filter(([b]) => b === 12 + i && i < 2).forEach(([, bt, len, n]) => piano((bar + i) * BAR + bt * BEAT, len * BEAT, midi(n) + 12, 0.07, 0.2))
  }
  bar += s.gap
  const full = s.part === 'together'
  s.chords.forEach((c, i) => playBar(bar + i, c, full))
  for (const [b, bt, len, n] of s.tune) lead((bar + b) * BAR + bt * BEAT, len * BEAT * 0.94, midi(n))
  // Verses start on a pickup beat, so the section starts one beat before its first bar.
  const pickup = s.tune === VERSE ? 1 / 3 : 0
  const { id, name, part, leader, repeatOf } = s
  sections.push({ id, name, startMs: ms(bar - pickup), endMs: ms(bar + 15 + (s.tune === VERSE ? 0.6 : 0.6)), part, ...(leader && { leader }), ...(repeatOf && { repeatOf }) })
  for (const [a, b, text] of s.lines) lines.push({ startMs: ms(bar + a), endMs: ms(bar + b), text })
  bar += 16
}
;['G2', 'B3', 'D4', 'G4', 'B4'].forEach((n, i) => piano(bar * BAR + i * 0.05, 3, midi(n), 0.13, 0))

// Small room, then normalize.
for (const ch of [L, R]) for (const [d, g] of [[0.031, 0.18], [0.047, 0.14], [0.071, 0.11], [0.113, 0.08]]) {
  const k = Math.round(d * RATE * (ch === L ? 1 : 1.07))
  for (let i = total - 1; i >= k; i--) ch[i] += g * ch[i - k]
}
let peak = 0
for (const ch of [L, R]) for (const v of ch) peak = Math.max(peak, Math.abs(v))
for (const ch of [L, R]) for (let i = 0; i < total; i++) ch[i] *= 0.7 / peak

writeWav('/tmp/my-bonnie.wav', [L, R])
execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', '/tmp/my-bonnie.wav', '-b:a', '128k', OUT + 'my-bonnie.mp3'])
rmSync('/tmp/my-bonnie.wav')
writeFileSync(new URL('../src/shared/my-bonnie.json', import.meta.url), JSON.stringify({
  id: 'my-bonnie', title: 'My Bonnie Lies over the Ocean', artist: 'Traditional', audioUrl: '/songs/my-bonnie.mp3',
  durationMs: Math.round((total / RATE) * 1000), lines, sections,
}, null, 1) + '\n')
