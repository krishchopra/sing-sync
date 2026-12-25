import type { Section, Song } from '../src/shared/song.ts'

const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max
const time = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v < 3_600_000

/** Songs come from the other person's browser, so check them before storing or relaying. */
export function parseSong(value: unknown, roomCode: string): Song | null {
  const s = value as Song
  if (!s || typeof s !== 'object') return null
  if (!str(s.id, 100) || !str(s.title, 200) || !str(s.audioUrl, 300) || !time(s.durationMs)) return null
  // Only audio this server serves: bundled songs, or this room's own upload.
  if (!/^\/songs\/[\w.-]+$/.test(s.audioUrl) && !s.audioUrl.startsWith(`/api/rooms/${roomCode}/audio/`)) return null
  if (!Array.isArray(s.lines) || s.lines.length > 1000 || !Array.isArray(s.sections) || s.sections.length > 200) return null
  if (!s.lines.every((l) => l && time(l.startMs) && time(l.endMs) && str(l.text, 500))) return null
  const okSection = (x: Section) =>
    x && str(x.id, 100) && str(x.name, 100) && time(x.startMs) && time(x.endMs) && x.endMs > x.startMs &&
    ['A', 'B', 'together'].includes(x.part) &&
    (x.leader === undefined || x.leader === 'A' || x.leader === 'B') &&
    (x.repeatOf === undefined || str(x.repeatOf, 100))
  if (!s.sections.every(okSection)) return null
  return s
}
