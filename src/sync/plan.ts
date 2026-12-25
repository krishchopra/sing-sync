import { other, resolveLeaders, type Singer, type Song } from '../shared/song.ts'

/** All times in the engine core are seconds. "Song time" is a position in the backing track. */

/** One stretch of the song where a single device plays the track and sends its mix. */
export interface Lead {
  leader: Singer
  /** Song time at which this device takes over the track. */
  from: number
}

/**
 * Passing the lead. The outgoing leader's last word ends at `release`; the next section starts at
 * `start`. Nothing is sung in between, so that is where the round trip is hidden.
 */
export interface Handover {
  from: Singer
  to: Singer
  release: number
  /** Where the outgoing leader starts hearing the new one: a little before `start`, to catch pickup notes. */
  join: number
  start: number
}

/**
 * A piece of one singer's recording, always cut in song time. Long sections are several takes, so the
 * partner already has the start of a chorus while its end is still being sung.
 */
export interface TakeSpec {
  singer: Singer
  sectionId: string
  from: number
  to: number
}

/** While `leader` sings a repeated section, they hear the partner's take from the earlier one. */
export interface Replay {
  leader: Singer
  take: number
  /** Added to the take's song time to land in the repeated section. */
  shift: number
  /** Where it plays in the repeated section. */
  from: number
  to: number
}

export interface Plan {
  leads: Lead[]
  /** handovers[i] is the change from leads[i] to leads[i + 1]. */
  handovers: Handover[]
  takes: TakeSpec[]
  replays: Replay[]
}

const TAIL = 0.15
const PICKUP = 0.5
const TAKE_BEFORE = 0.8
const TAKE_AFTER = 0.4
const TAKE_LENGTH = 4

export function buildPlan(song: Song): Plan {
  const leaders = resolveLeaders(song)
  const sections = song.sections.map((s, i) => ({
    ...s,
    start: s.startMs / 1000,
    end: s.endMs / 1000,
    leader: leaders[i],
  }))
  const leads: Lead[] = [{ leader: leaders[0] ?? 'A', from: 0 }]
  const handovers: Handover[] = []

  sections.forEach((s, i) => {
    const current = leads[leads.length - 1]
    if (s.leader === current.leader) return
    const previous = sections[i - 1]
    const sung = song.lines
      .filter((l) => l.startMs / 1000 < s.start && l.endMs / 1000 > previous.start)
      .map((l) => l.endMs / 1000)
    const lastWord = sung.length ? Math.max(...sung) + TAIL : previous.end
    // Never before the current lead began, however the song is annotated.
    const release = Math.min(s.start, Math.max(lastWord, current.from, previous.start))
    const join = s.start - Math.min(PICKUP, (s.start - release) / 4)
    handovers.push({ from: current.leader, to: s.leader, release, join, start: s.start })
    leads.push({ leader: s.leader, from: release })
  })

  const takes: TakeSpec[] = []
  for (const singer of ['A', 'B'] as const) {
    const mine = sections.filter((s) => s.part === 'together' || s.part === singer)
    mine.forEach((s, i) => {
      // Neighbouring takes by one singer meet in the middle instead of overlapping, so no word doubles.
      const before = i > 0 ? (mine[i - 1].end + s.start) / 2 : 0
      const after = i < mine.length - 1 ? (s.end + mine[i + 1].start) / 2 : song.durationMs / 1000
      const from = Math.max(before, s.start - TAKE_BEFORE, 0)
      const to = Math.max(s.start, Math.min(after, s.end + TAKE_AFTER))
      const count = Math.ceil((to - from) / TAKE_LENGTH)
      const cut = (n: number) => (n === count ? to : from + ((to - from) * n) / count)
      for (let n = 0; n < count; n++) takes.push({ singer, sectionId: s.id, from: cut(n), to: cut(n + 1) })
    })
  }

  const replays: Replay[] = []
  for (const s of sections) {
    const source = sections.find((x) => x.id === s.repeatOf)
    if (s.part !== 'together' || !source || source.end > s.start) continue
    const shift = s.start - source.start
    takes.forEach((t, take) => {
      if (t.sectionId !== source.id || t.singer !== other(s.leader)) return
      const to = Math.min(t.to + shift, s.end + TAKE_AFTER)
      if (to > t.from + shift) replays.push({ leader: s.leader, take, shift, from: t.from + shift, to })
    })
  }
  return { leads, handovers, takes, replays }
}

export const leadIndexAt = (plan: Plan, song: number): number =>
  Math.max(0, plan.leads.findLastIndex((l) => l.from <= song))

/** Slowing the music more than this is noticeable, so a very short gap ends in a brief rest instead. */
export const MAX_STRETCH = 1.25

/**
 * What the outgoing leader hears between their last word and the partner's arrival.
 *
 * The partner only reaches `release` one trip later, and their music needs another trip back, so it
 * arrives `loop` seconds late. The outgoing leader's private copy of the track is slowed (same pitch)
 * across the gap to use up exactly that time.
 */
export function planBridge(handover: Handover, loop: number) {
  const music = handover.join - handover.release
  const wait = music + Math.max(0, loop)
  return { music, wait, played: Math.min(wait, music * MAX_STRETCH) }
}
