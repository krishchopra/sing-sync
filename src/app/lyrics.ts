import type { LyricLine, Part, Section, Singer, Song } from '../shared/song.ts'

export interface DraftLine {
  text: string
  /** null until the line has been timed. */
  startMs: number | null
  /** Known end, from an empty timestamp in an LRC file. */
  endMs?: number
}

export interface DraftSection {
  name: string
  lines: DraftLine[]
}

export interface Draft {
  title?: string
  artist?: string
  sections: DraftSection[]
}

const STAMP = /\[(\d{1,3}):(\d{1,2}(?:[.:]\d{1,3})?)\]/g
const META = /^\[(ar|ti|al|au|by|re|ve|length|offset|la|#):?\s*(.*)\]$/i
const SECTION_WORD = /^(intro|verse|pre-?\s?chorus|chorus|post-?\s?chorus|hook|refrain|bridge|outro|interlude|breakdown|instrumental)\b/i

const toMs = (min: string, sec: string) => Math.round((Number(min) * 60 + Number(sec.replace(':', '.'))) * 1000)
const normal = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim()
const fingerprint = (lines: { text: string }[]) => lines.map((l) => normal(l.text)).join('\n')

/** "[Chorus]", "[Verse 1: Maya]", "Chorus:" or a bare "Chorus". */
function headerName(line: string): string | null {
  const inner = /^\[(.+)\]$/.exec(line)?.[1] ?? (SECTION_WORD.test(line) && /^[\w -]+:?$/.test(line) && line.split(' ').length <= 2 ? line : null)
  if (!inner) return null
  return inner.split(':')[0].trim() || null
}

/** Reads LRC files (timed) and plain lyrics (untimed). Blank lines and [Headers] separate sections. */
export function parseLyrics(source: string): Draft {
  const draft: Draft = { sections: [] }
  const rows = source.replace(/\r/g, '').replace(/^\uFEFF/, '').split('\n').map((r) => r.trim())
  const timed = rows.some((r) => /^\[\d{1,3}:\d/.test(r))
  let offset = 0
  type Entry = { at: number | null; text: string } | { header: string }
  const entries: Entry[] = []

  for (const row of rows) {
    const stamps = [...row.matchAll(STAMP)]
    if (stamps.length && row.startsWith('[')) {
      const text = row.replace(STAMP, '').replace(/<\d+:\d+(?:\.\d+)?>/g, '').replace(/\s+/g, ' ').trim()
      for (const [, m, s] of stamps) entries.push({ at: toMs(m, s), text })
      continue
    }
    const meta = META.exec(row)
    if (meta) {
      if (/ti/i.test(meta[1])) draft.title = meta[2].trim()
      if (/ar/i.test(meta[1])) draft.artist = meta[2].trim()
      if (/offset/i.test(meta[1])) offset = Number(meta[2]) || 0
      continue
    }
    const header = headerName(row)
    if (header) entries.push({ header })
    else if (!timed) entries.push({ at: null, text: row })
  }
  // One LRC line may carry several timestamps, for repeats.
  if (timed && !entries.some((e) => 'header' in e)) entries.sort((a, b) => ('at' in a && 'at' in b ? a.at! - b.at! : 0))

  let current: DraftSection | null = null
  const begin = (name: string) => {
    current = { name, lines: [] }
    draft.sections.push(current)
  }
  for (const e of entries) {
    if ('header' in e) {
      begin(e.header)
      continue
    }
    const at = e.at === null ? null : Math.max(0, e.at - offset)
    const last: DraftLine | undefined = (current as DraftSection | null)?.lines.at(-1)
    if (!e.text) {
      if (last && at !== null) last.endMs = at
      if (last) current = null
      continue
    }
    if (!current) begin('')
    ;(current as unknown as DraftSection).lines.push({ text: e.text, startMs: at })
  }

  // Lyrics sites often write "[Chorus]" with nothing under it the second time.
  draft.sections = draft.sections.map((s, i) => {
    if (s.lines.length || timed) return s
    const same = draft.sections.slice(0, i).find((x) => normal(x.name) === normal(s.name) && x.lines.length)
    return same ? { name: s.name, lines: same.lines.map((l) => ({ ...l })) } : s
  }).filter((s) => s.lines.length)

  nameSections(draft.sections)
  return draft
}

/** Unnamed sections: words that come back are the chorus, the rest are verses. */
function nameSections(sections: DraftSection[]) {
  const counts = new Map<string, number>()
  for (const s of sections) counts.set(fingerprint(s.lines), (counts.get(fingerprint(s.lines)) ?? 0) + 1)
  let verse = 0
  for (const s of sections) {
    if (s.name) {
      if (/^verse/i.test(s.name)) verse++
      continue
    }
    s.name = counts.get(fingerprint(s.lines))! > 1 ? 'Chorus' : `Verse ${++verse}`
  }
}

/**
 * Timed lyrics often come as one long run, while the plain version of the same song has stanza breaks.
 * Borrow the breaks when the words agree, or else break at the long pauses.
 */
export function addStanzas(timed: Draft, plainText: string | null): Draft {
  const guessed = (name: string) => /^(verse|chorus)( \d+)?$/i.test(name)
  // Real headers in the file beat anything we can guess.
  if (timed.sections.some((s) => !guessed(s.name))) return timed
  if (timed.sections.length > 2) return { ...timed, sections: pullOutChorus(timed.sections) }
  const lines = timed.sections.flatMap((s) => s.lines)
  const plain = plainText ? parseLyrics(plainText) : null
  const plainLines = plain?.sections.flatMap((s) => s.lines) ?? []
  let sections: DraftSection[] = []
  if (plain && plain.sections.length > 1 && plainLines.length === lines.length && plainLines.every((l, i) => normal(l.text) === normal(lines[i].text))) {
    let at = 0
    sections = plain.sections.map((s) => ({ name: guessed(s.name) ? '' : s.name, lines: lines.slice(at, (at += s.lines.length)) }))
  } else {
    const gaps = lines.slice(1).map((l, i) => l.startMs! - lines[i].startMs!)
    const typical = [...gaps].sort((a, b) => a - b)[gaps.length >> 1] ?? 4000
    sections = [{ name: '', lines: lines.slice(0, 1) }]
    lines.slice(1).forEach((l, i) => {
      if (gaps[i] > Math.max(6000, typical * 1.8)) sections.push({ name: '', lines: [] })
      sections.at(-1)!.lines.push(l)
    })
  }
  return { ...timed, sections: pullOutChorus(sections) }
}

/** Mostly the same words, allowing for a changed word or an extra "oh". */
function alike(a: string, b: string): boolean {
  const x = new Set(normal(a).split(' ')), y = new Set(normal(b).split(' '))
  const shared = [...x].filter((w) => y.has(w)).length
  return shared / Math.max(x.size, y.size) >= 0.7
}

/** The longest run of lines that comes back later is the chorus. Cuts it out wherever it appears. */
function pullOutChorus(sections: DraftSection[]): DraftSection[] {
  const lines = sections.flatMap((s) => s.lines)
  const cuts = new Set<number>()
  let at = 0
  for (const s of sections) cuts.add((at += s.lines.length))

  let best = { start: 0, length: 0 }
  for (let i = 0; i < lines.length; i++)
    for (let j = i + 1; j < lines.length; j++) {
      let k = 0
      while (j + k < lines.length && i + k < j && k < 12 && alike(lines[i + k].text, lines[j + k].text)) k++
      if (k > best.length) best = { start: i, length: k }
    }
  const chorusStarts = new Set<number>()
  if (best.length >= 3)
    for (let i = 0; i + best.length <= lines.length; ) {
      const hits = Array.from({ length: best.length }, (_, k) => alike(lines[best.start + k].text, lines[i + k].text)).filter(Boolean).length
      if (hits / best.length < 0.75) { i++; continue }
      for (let k = 1; k < best.length; k++) cuts.delete(i + k)
      cuts.add(i).add(i + best.length)
      chorusStarts.add(i)
      i += best.length
    }

  const pieces: DraftSection[] = []
  let from = 0
  for (const to of [...cuts].sort((a, b) => a - b)) {
    if (to <= from) continue
    const chorus = chorusStarts.has(from)
    const last = pieces.at(-1)
    const own = lines.slice(from, to)
    // A stray single line belongs with the lines before it.
    if (best.length >= 3 && own.length === 1 && last && last.name !== 'Chorus' && !chorus) last.lines.push(...own)
    else pieces.push({ name: chorus ? 'Chorus' : best.length >= 3 ? 'Verse' : '', lines: own })
    from = to
  }
  let verse = 0
  if (best.length >= 3) for (const p of pieces) if (p.name === 'Verse') p.name = `Verse ${++verse}`
  nameSections(pieces)
  return pieces
}

/** Moves all lyrics and parts earlier or later against the music. */
export function shiftSong(song: Song, byMs: number): Song {
  const move = <T extends { startMs: number; endMs: number }>(x: T): T => ({
    ...x, startMs: Math.max(0, x.startMs + byMs), endMs: Math.max(1, Math.min(song.durationMs, x.endMs + byMs)),
  })
  const real = (x: { startMs: number; endMs: number }) => x.endMs > x.startMs
  return { ...song, lines: song.lines.map(move).filter(real), sections: song.sections.map(move).filter(real) }
}

export const isTimed = (draft: Draft) => draft.sections.length > 0 && draft.sections.every((s) => s.lines.every((l) => l.startMs !== null))

/** Verses alternate between the two singers. Everything else starts out together. */
function suggestPart(name: string, verseCount: number): Part {
  return /^verse/i.test(name) ? (verseCount % 2 === 0 ? 'A' : 'B') : 'together'
}

export function draftToSong(draft: Draft, base: Pick<Song, 'id' | 'title' | 'audioUrl' | 'durationMs'> & { artist?: string }): Song {
  if (!isTimed(draft)) throw new Error('Some lines have no timing yet')
  const flat = draft.sections.flatMap((s, section) => s.lines.map((l) => ({ ...l, startMs: l.startMs!, section })))
  flat.sort((a, b) => a.startMs - b.startMs)
  const gaps = flat.slice(1).map((l, i) => l.startMs - flat[i].startMs).filter((g) => g > 300).sort((a, b) => a - b)
  const typical = gaps[Math.floor(gaps.length / 2)] ?? 4000

  const lines = flat.map((l, i) => {
    const next = flat[i + 1]?.startMs ?? base.durationMs
    // Without a known end, a line lasts about as long as the others, so a long pause stays a pause.
    const guess = l.startMs + Math.max(1500, typical * 1.3)
    return { startMs: l.startMs, endMs: Math.max(l.startMs + 200, Math.min(next, l.endMs ?? guess, base.durationMs)), text: l.text, section: l.section }
  })

  let verses = 0
  const sections: Section[] = []
  const prints: string[] = []
  draft.sections.forEach((s, i) => {
    const own = lines.filter((l) => l.section === i)
    if (!own.length) return
    const print = fingerprint(own)
    const repeat = prints.indexOf(print)
    const part = suggestPart(s.name, verses)
    if (/^verse/i.test(s.name)) verses++
    sections.push({
      id: `s${i + 1}`,
      name: s.name.slice(0, 60),
      startMs: own[0].startMs,
      endMs: own.at(-1)!.endMs,
      part,
      ...(repeat >= 0 && { repeatOf: sections[repeat].id }),
    })
    prints.push(print)
  })
  sections.sort((a, b) => a.startMs - b.startMs)
  sections.forEach((s, i) => {
    const next = sections[i + 1]
    if (next && s.endMs > next.startMs) s.endMs = next.startMs
  })
  const plain: LyricLine[] = lines.map(({ startMs, endMs, text }) => ({ startMs, endMs, text }))
  return { ...base, artist: base.artist ?? draft.artist, lines: plain, sections: sections.filter((s) => s.endMs > s.startMs) }
}

/** Changes who sings a section. */
export function setPart(song: Song, id: string, part: Part, leader?: Singer): Song {
  return tidy(song, song.sections.map((s) => (s.id === id ? withPart(s, part, leader) : s)))
}

/** Changes who sings one line, splitting its section where needed. */
export function setLinePart(song: Song, lineStartMs: number, part: Part): Song {
  const sections = song.sections.flatMap((s) => {
    if (lineStartMs < s.startMs || lineStartMs >= s.endMs || s.part === part) return [s]
    const lines = linesIn(song, s)
    const i = lines.findIndex((l) => l.startMs === lineStartMs)
    if (i < 0) return [s]
    const piece = (from: number, to: number, p: Part): Section[] =>
      from >= to ? [] : [{
        ...withPart(s, p, p === s.part ? s.leader : undefined),
        startMs: from === 0 ? s.startMs : lines[from].startMs,
        endMs: to === lines.length ? s.endMs : Math.min(lines[to - 1].endMs, lines[to].startMs),
      }]
    return [...piece(0, i, s.part), ...piece(i, i + 1, part), ...piece(i + 1, lines.length, s.part)]
  })
  return tidy(song, sections)
}

function withPart({ leader: _old, ...rest }: Section, part: Part, leader?: Singer): Section {
  return { ...rest, part, ...(part === 'together' && leader && { leader }) }
}

export const linesIn = (song: Pick<Song, 'lines'>, s: Section) => song.lines.filter((l) => l.startMs >= s.startMs && l.startMs < s.endMs)
/** Pieces of one section share the part of the id before the tilde. */
export const wholeId = (id: string) => id.split('~')[0]

/** Merges neighbouring pieces of a section that ended up alike, renumbers them, and finds repeats again. */
function tidy(song: Song, sections: Section[]): Song {
  const merged: Section[] = []
  for (const s of sections) {
    const last = merged.at(-1)
    if (last && wholeId(last.id) === wholeId(s.id) && last.part === s.part && last.leader === s.leader) merged[merged.length - 1] = { ...last, endMs: s.endMs }
    else merged.push({ ...s })
  }
  const seen = new Map<string, number>()
  for (const s of merged) {
    const whole = wholeId(s.id)
    const n = (seen.get(whole) ?? 0) + 1
    seen.set(whole, n)
    s.id = n === 1 ? whole : `${whole}~${n}`
  }
  return linkRepeats({ ...song, sections: merged })
}

/**
 * A section repeats an earlier one when it has the same words at the same pace, to within a few
 * milliseconds. alignRepeats() gives true repeats identical timing, so nothing else passes.
 */
export function linkRepeats(song: Song): Song {
  const shape = song.sections.map((s) => linesIn(song, s).map((l) => ({ at: l.startMs - s.startMs, text: normal(l.text) })))
  const same = (i: number, j: number) => {
    const a = song.sections[i], b = song.sections[j]
    return shape[i].length > 0 && shape[i].length === shape[j].length &&
      Math.abs(a.endMs - a.startMs - (b.endMs - b.startMs)) <= 5 &&
      shape[i].every((l, k) => l.text === shape[j][k].text && Math.abs(l.at - shape[j][k].at) <= 5)
  }
  return {
    ...song,
    sections: song.sections.map((s, i) => {
      const { repeatOf: _old, ...rest } = s
      const first = song.sections.findIndex((_, j) => j < i && same(i, j))
      return first >= 0 ? { ...rest, repeatOf: song.sections[first].id } : rest
    }),
  }
}

/** "3:07" */
export const clock = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}`
