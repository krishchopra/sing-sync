import { describe, expect, it } from 'vitest'
import type { Section, Song } from '../../../src/shared/song.ts'
import { buildPlan, leadIndexAt, MAX_STRETCH, planBridge } from '../../../src/sync/plan.ts'

const section = (id: string, start: number, end: number, part: Section['part'], more: Partial<Section> = {}): Section => ({
  id, name: id, startMs: start * 1000, endMs: end * 1000, part, ...more,
})
const song = (sections: Section[], lines: [number, number][] = []): Song => ({
  id: 's', title: '', audioUrl: '', durationMs: 60000, sections,
  lines: lines.map(([a, b]) => ({ startMs: a * 1000, endMs: b * 1000, text: '' })),
})

/** Own verses, then harmony only on the pre-chorus, chorus and outro. */
const typical = song(
  [
    section('v1', 2, 10, 'A'),
    section('v2', 12, 20, 'B'),
    section('pre', 20, 24, 'together'),
    section('c1', 24, 32, 'together'),
    section('v3', 36, 42, 'A'),
    section('c2', 42, 50, 'together', { repeatOf: 'c1' }),
    section('outro', 52, 58, 'together', { leader: 'B' }),
  ],
  [[2, 8], [12, 32], [36, 50], [52, 58]],
)

describe('plan', () => {
  it('changes leader only where the song needs it', () => {
    expect(buildPlan(typical).leads.map((l) => l.leader)).toEqual(['A', 'B', 'A', 'B'])
  })

  it('hands over after the last sung word and before the next section', () => {
    const { handovers } = buildPlan(typical)
    expect(handovers[0]).toMatchObject({ from: 'A', to: 'B', start: 12 })
    expect(handovers[0].release).toBeCloseTo(8.15)
    for (const h of handovers) {
      expect(h.release).toBeLessThanOrEqual(h.join)
      expect(h.join).toBeLessThanOrEqual(h.start)
    }
  })

  it('switches exactly on the boundary when singing runs right up to it', () => {
    const { handovers } = buildPlan(song([section('a', 0, 5, 'A'), section('b', 5, 9, 'B')], [[0, 5], [5, 9]]))
    expect(handovers[0]).toMatchObject({ release: 5, join: 5, start: 5 })
  })

  it('records only the sections each person sings, without doubling neighbours', () => {
    const { takes } = buildPlan(typical)
    expect(takes.filter((t) => t.singer === 'A').map((t) => t.sectionId)).toEqual(['pre', 'c1', 'c2', 'v1', 'v3', 'outro'].sort((a, b) => order(a) - order(b)))
    expect(takes.filter((t) => t.singer === 'B').map((t) => t.sectionId)).toEqual(['v2', 'pre', 'c1', 'c2', 'outro'])
    for (const singer of ['A', 'B']) {
      const mine = takes.filter((t) => t.singer === singer)
      mine.slice(1).forEach((t, i) => expect(t.from).toBeGreaterThanOrEqual(mine[i].to))
    }
  })

  it('gives the repeated chorus leader the partner’s earlier take', () => {
    const { replays, takes } = buildPlan(typical)
    expect(replays).toHaveLength(1)
    expect(replays[0]).toMatchObject({ leader: 'A', shift: 18, from: 42, to: 50 })
    expect(takes[replays[0].take]).toMatchObject({ singer: 'B', sectionId: 'c1' })
  })

  it('finds the lead at any position', () => {
    const plan = buildPlan(typical)
    expect([-1, 5, 9, 25, 40, 55].map((t) => plan.leads[leadIndexAt(plan, t)].leader)).toEqual(['A', 'A', 'B', 'B', 'A', 'B'])
  })
})

const order = (id: string) => typical.sections.findIndex((s) => s.id === id)

describe('bridge', () => {
  const handover = { from: 'A', to: 'B', release: 8, join: 11.5, start: 12 } as const

  it('fills the whole wait when the gap is long enough', () => {
    const b = planBridge(handover, 0.6)
    expect(b.wait).toBeCloseTo(4.1)
    expect(b.played).toBe(b.wait)
  })

  it('never slows the music past the limit', () => {
    const b = planBridge({ ...handover, release: 11 }, 0.8)
    expect(b.played).toBeCloseTo(0.5 * MAX_STRETCH)
    expect(b.wait).toBeCloseTo(1.3)
  })
})
