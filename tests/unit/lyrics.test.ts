import { describe, expect, it } from 'vitest'
import { addStanzas, draftToSong, isTimed, linkRepeats, parseLyrics, setLinePart, setPart, shiftSong } from '../../src/app/lyrics.ts'
import { alignRepeats, findRepeat } from '../../src/app/repeats.ts'
import { forSeat } from '../../src/app/library.ts'
import { guessFromFileName, rank } from '../../src/app/lyricSearch.ts'
import { leaderAt, resolveLeaders, type Song } from '../../src/shared/song.ts'
import { demoSong, syncTestSong } from '../../src/app/songs.ts'
import { parseSong } from '../../server/validate.ts'

const base = { id: 'x', title: 'T', audioUrl: '/songs/x.mp3', durationMs: 60_000 }

describe('parseLyrics', () => {
  it('reads an LRC file with metadata, blank-line sections and a repeated chorus', () => {
    const draft = parseLyrics(`[ti:Hello]\n[ar:Us]\n[00:01.00]one\n[00:03.50]two\n[00:06.00]\n[00:08.00]la la\n[00:10.00]\n[00:12.00]three\n[00:14.00]four\n[00:16.00]\n[00:18.00]La, la!`)
    expect(draft.title).toBe('Hello')
    expect(isTimed(draft)).toBe(true)
    expect(draft.sections.map((s) => s.name)).toEqual(['Verse 1', 'Chorus', 'Verse 2', 'Chorus'])
    const song = draftToSong(draft, base)
    expect(song.sections.map((s) => s.part)).toEqual(['A', 'together', 'B', 'together'])
    expect(song.sections[3].repeatOf).toBe(song.sections[1].id)
    expect(song.sections[0]).toMatchObject({ startMs: 1000, endMs: 6000 })
  })

  it('reads several timestamps on one line and [m:ss:xx]', () => {
    const draft = parseLyrics('[00:10.00][00:30.00]again\n[00:20:50]middle')
    expect(draft.sections.flatMap((s) => s.lines.map((l) => l.startMs))).toEqual([10_000, 20_500, 30_000])
  })

  it('reads plain lyrics with headers, and fills in a bare second [Chorus]', () => {
    const draft = parseLyrics('[Verse 1: Maya]\nhey\nyou\n\n[Pre-Chorus]\nalmost\n\n[Chorus]\nsing\n\n[Verse 2]\nho\n\n[Chorus]')
    expect(isTimed(draft)).toBe(false)
    expect(draft.sections.map((s) => s.name)).toEqual(['Verse 1', 'Pre-Chorus', 'Chorus', 'Verse 2', 'Chorus'])
    expect(draft.sections[4].lines.map((l) => l.text)).toEqual(['sing'])
  })

  it('does not take an ordinary lyric for a header', () => {
    expect(parseLyrics('Bridge over the river\nHook me up tonight').sections).toHaveLength(1)
  })
})

describe('parts', () => {
  const song = syncTestSong
  it('keeps the previous leader through a together section, unless told otherwise', () => {
    expect(resolveLeaders(song)).toEqual(['A', 'A', 'B', 'B', 'B'])
    expect(resolveLeaders(setPart(song, 'outro', 'together', 'A')).at(-1)).toBe('A')
    expect(leaderAt(song, 21_000)).toBe('A')
    expect(leaderAt(song, 22_000)).toBe('B')
  })
  it('gives one line to someone else, and undoes it cleanly', () => {
    const changed = setLinePart(song, 8000, 'B')
    expect(changed.sections.slice(0, 2).map((s) => [s.id, s.part, s.startMs, s.endMs])).toEqual([['verse-a', 'A', 4000, 8000], ['verse-a~2', 'B', 8000, 12000]])
    expect(setLinePart(changed, 8000, 'A').sections.map((s) => s.id)).toEqual(song.sections.map((s) => s.id))
  })
  it('still replays the shared half of a chorus when one line becomes a solo in both', () => {
    const one = setLinePart(song, 12_000, 'A')
    expect(one.sections.some((s) => s.repeatOf)).toBe(false)
    const both = setLinePart(one, 30_000, 'B')
    expect(both.sections.find((s) => s.id === 'chorus-2~2')?.repeatOf).toBe('chorus-1~2')
  })
  it('keeps every bundled repeat', () => {
    for (const s of [song, demoSong]) expect(linkRepeats(s).sections.map((x) => x.repeatOf)).toEqual(s.sections.map((x) => x.repeatOf))
  })
  it('follows the people when seats swap', () => {
    const swapped = forSeat({ song, me: 'A' }, 'B')
    expect(resolveLeaders(swapped)).toEqual(['B', 'B', 'A', 'A', 'A'])
  })
})

describe('lyrics library', () => {
  it('reads the song name from typical karaoke file names', () => {
    expect(guessFromFileName('Some Singer - some song (Karaoke Version).mp3')).toEqual({ artist: 'Some Singer', title: 'some song' })
    expect(guessFromFileName('01 my_song.m4a')).toEqual({ artist: '', title: 'my song' })
  })
  it('prefers timed lyrics, then the closest length', () => {
    const f = (id: number, duration: number, synced: boolean) => ({ id, duration, trackName: '', artistName: '', albumName: null, plainLyrics: 'x', syncedLyrics: synced ? '[00:01.00]x' : null })
    expect(rank([f(1, 200, false), f(2, 260, true), f(3, 205, true)], 200_000).map((x) => x.id)).toEqual([3, 2, 1])
  })
  it('borrows stanza breaks from the plain version', () => {
    const timed = parseLyrics('[00:01.00]a\n[00:02.00]b\n[00:03.00]c\n[00:04.00]a\n[00:05.00]b')
    expect(addStanzas(timed, 'a\nb\n\nc\n\na\nb').sections.map((s) => s.name)).toEqual(['Chorus', 'Verse 1', 'Chorus'])
  })
  it('finds a chorus that comes back inside one long run of lines, even with a word changed', () => {
    const rows = ['first thing here', 'second thing there', 'we sing it loud', 'we sing it far away', 'we sing it home', 'third thing now', 'fourth thing later', 'we sing it loud', 'we sing it so far away', 'we sing it home', 'goodbye']
    const timed = parseLyrics(rows.map((r, i) => `[00:${String(i * 4).padStart(2, '0')}.00]${r}`).join('\n'))
    const { sections } = addStanzas(timed, null)
    expect(sections.map((s) => [s.name, s.lines.length])).toEqual([['Verse 1', 2], ['Chorus', 3], ['Verse 2', 2], ['Chorus', 3], ['Verse 3', 1]])
  })
  it('slides words and parts together', () => {
    const s = shiftSong(syncTestSong, -500)
    expect([s.lines[0].startMs, s.sections[0].startMs]).toEqual([3500, 3500])
  })
})

describe('repeats', () => {
  const rate = 4000
  const noise = (seconds: number, seed: number) => Float32Array.from({ length: seconds * rate }, () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1)
  const pcm = new Float32Array(40 * rate)
  const chorus = noise(8, 5)
  pcm.set(noise(40, 9))
  pcm.set(chorus, 5 * rate)
  pcm.set(chorus, 25.25 * rate)

  it('finds the exact start from a badly tapped one', () => {
    expect(findRepeat(pcm, 5000, 25_600, 8000)?.startMs).toBeCloseTo(25_250, 0)
  })
  it('rejects a repeat whose music differs', () => {
    expect(findRepeat(pcm, 5000, 15_000, 8000)).toBeNull()
  })
  it('corrects or removes repeats in a song', () => {
    const make = (startMs: number): Song => ({ ...base, lines: [], sections: [
      { id: 'a', name: 'Chorus', startMs: 5000, endMs: 13_000, part: 'together' },
      { id: 'b', name: 'Chorus', startMs, endMs: startMs + 7000, part: 'together', repeatOf: 'a' }] })
    expect(alignRepeats(make(25_100), pcm).sections[1]).toMatchObject({ startMs: 25_250, endMs: 33_250, repeatOf: 'a' })
    expect(alignRepeats(make(15_000), pcm).sections[1].repeatOf).toBeUndefined()
  })
})

describe('bundled songs', () => {
  it.each([demoSong, syncTestSong])('$title is well formed, with room for every handover', (song) => {
    expect(parseSong(song, 'room')).not.toBeNull()
    const leaders = resolveLeaders(song)
    song.sections.forEach((s, i) => {
      const next = song.sections[i + 1]
      expect(s.endMs).toBeGreaterThan(s.startMs)
      if (next) expect(next.startMs - s.endMs).toBeGreaterThanOrEqual(leaders[i] === leaders[i + 1] ? 0 : 2000)
      const first = song.sections.find((x) => x.id === s.repeatOf)
      if (first) expect(Math.abs(s.endMs - s.startMs - (first.endMs - first.startMs))).toBeLessThanOrEqual(2)
    })
    for (const l of song.lines) expect(song.sections.some((s) => l.startMs >= s.startMs && l.endMs <= s.endMs)).toBe(true)
  })
})
