import bonnie from '../shared/my-bonnie.json'
import type { Song } from '../shared/song.ts'

export const demoSong = bonnie as Song

/** Hidden: /?song=sync-test picks it. Clicks at 120 bpm, first beat at 0 ms. Used by the end-to-end tests. */
const s = 1000
export const syncTestSong: Song = {
  id: 'sync-test',
  title: 'Sync test',
  audioUrl: '/songs/sync-test.wav',
  durationMs: 46 * s,
  lines: [
    { startMs: 4 * s, endMs: 8 * s, text: 'One two three four, A sings alone' },
    { startMs: 8 * s, endMs: 12 * s, text: 'five six seven eight, still A' },
    { startMs: 12 * s, endMs: 16 * s, text: 'Both of us on every beat' },
    { startMs: 16 * s, endMs: 20 * s, text: 'both of us together' },
    { startMs: 22 * s, endMs: 26 * s, text: 'One two three four, B sings alone' },
    { startMs: 26 * s, endMs: 30 * s, text: 'five six seven eight, still B' },
    { startMs: 30 * s, endMs: 34 * s, text: 'Both of us on every beat' },
    { startMs: 34 * s, endMs: 38 * s, text: 'both of us together' },
    { startMs: 40 * s, endMs: 44 * s, text: 'Together to the end' },
  ],
  sections: [
    { id: 'verse-a', name: 'Verse 1', startMs: 4 * s, endMs: 12 * s, part: 'A' },
    { id: 'chorus-1', name: 'Chorus', startMs: 12 * s, endMs: 20 * s, part: 'together', leader: 'A' },
    { id: 'verse-b', name: 'Verse 2', startMs: 22 * s, endMs: 30 * s, part: 'B' },
    { id: 'chorus-2', name: 'Chorus', startMs: 30 * s, endMs: 38 * s, part: 'together', leader: 'B', repeatOf: 'chorus-1' },
    { id: 'outro', name: 'Outro', startMs: 40 * s, endMs: 44 * s, part: 'together' },
  ],
}

// Read once at load: joining a room replaces the address.
const requested = typeof location === 'undefined' ? null : new URLSearchParams(location.search).get('song')

export const initialSong = (): Song => (requested === 'sync-test' ? syncTestSong : demoSong)
