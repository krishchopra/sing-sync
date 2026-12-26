/** The two people in a room. A opened the room, B joined it. */
export type Singer = 'A' | 'B'
export type Part = Singer | 'together'

export interface LyricLine {
  startMs: number
  endMs: number
  text: string
}

export interface Section {
  id: string
  name: string
  startMs: number
  endMs: number
  /** Who sings: one person alone, or both. */
  part: Part
  /** For together sections: who carries the beat. The other person harmonizes. */
  leader?: Singer
  /** Id of an earlier matching section, e.g. chorus 2 repeats chorus 1. Same length, same music. */
  repeatOf?: string
}

export interface Song {
  id: string
  title: string
  artist?: string
  audioUrl: string
  durationMs: number
  lines: LyricLine[]
  /** Sorted, not overlapping. Gaps between sections are instrumental. */
  sections: Section[]
}

export const other = (s: Singer): Singer => (s === 'A' ? 'B' : 'A')

/**
 * Who leads each section. Solos are led by their singer. A together section uses its
 * explicit leader, or else carries on with whoever led before it, which avoids a handover.
 */
export function resolveLeaders(song: Pick<Song, 'sections'>): Singer[] {
  const firstSolo = song.sections.find((s) => s.part !== 'together')
  let current: Singer = (firstSolo?.part as Singer | undefined) ?? 'A'
  return song.sections.map((s) => {
    current = s.part === 'together' ? (s.leader ?? current) : s.part
    return current
  })
}

/** Index of the section playing at `ms`, or -1 in an instrumental gap. */
export function sectionIndexAt(song: Pick<Song, 'sections'>, ms: number): number {
  return song.sections.findIndex((s) => ms >= s.startMs && ms < s.endMs)
}

/** Whose turn it is to lead at `ms`. During a gap, the previous leader keeps leading until the next section starts. */
export function leaderAt(song: Pick<Song, 'sections'>, ms: number): Singer {
  const leaders = resolveLeaders(song)
  let leader = leaders[0] ?? 'A'
  song.sections.forEach((s, i) => {
    if (s.startMs <= ms) leader = leaders[i]
  })
  return leader
}
