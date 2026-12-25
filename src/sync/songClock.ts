/**
 * Where the song is, as heard on this device, against the AudioContext's own time.
 *
 * It is a list of segments, because over one song a device alternates between playing the track itself
 * and hearing it arrive in the partner's mix. Within a segment, `offset = songTime - contextTime`
 * is interpolated between anchors and is flat outside them.
 */
export interface Anchor {
  at: number
  offset: number
}

export class Segment {
  readonly from: number
  readonly anchors: Anchor[]

  constructor(from: number, anchors: Anchor[]) {
    this.from = from
    this.anchors = anchors
  }

  offsetAt(at: number): number {
    const a = this.anchors
    const i = a.findIndex((x) => x.at > at)
    if (i === 0) return a[0].offset
    if (i < 0) return a[a.length - 1].offset
    const p = a[i - 1]
    const q = a[i]
    return p.offset + ((q.offset - p.offset) * (at - p.at)) / (q.at - p.at)
  }

  songAt(at: number): number {
    return at + this.offsetAt(at)
  }

  contextAt(song: number): number {
    let at = song - this.anchors[0].offset
    for (let i = 0; i < 40; i++) {
      const next = song - this.offsetAt(at)
      if (Math.abs(next - at) < 1e-7) return next
      at = next
    }
    return at
  }
}

export class SongClock {
  readonly segments: Segment[] = []

  push(segment: Segment): void {
    this.segments.push(segment)
  }

  songAt(at: number): number | null {
    const s = this.segments.findLast((x) => x.from <= at) ?? this.segments[0]
    return s ? s.songAt(at) : null
  }

  contextAt(song: number): number | null {
    const s = this.segments.findLast((x) => x.songAt(x.from) <= song) ?? this.segments[0]
    return s ? s.contextAt(song) : null
  }
}

const JITTER = 0.002
const AGREE = 0.005

/**
 * Follows the partner's mix. Tiny wobbles are ignored so recordings are not bent by measurement noise,
 * and a jump has to be seen twice before it is believed.
 */
export class HeardSegment extends Segment {
  locked = false
  private pending: Anchor | null = null

  constructor(from: number, expected: Anchor) {
    super(from, [expected])
  }

  /** Returns whether the measurement was believed. */
  measure(at: number, offset: number): boolean {
    const last = this.anchors[this.anchors.length - 1]
    if (this.locked && Math.abs(offset - last.offset) <= JITTER) {
      this.pending = null
      return true
    }
    const seen = this.pending
    if (!seen || Math.abs(seen.offset - offset) > AGREE) {
      this.pending = { at, offset }
      return false
    }
    this.pending = null
    if (this.locked) {
      // The change happened somewhere between the last steady reading and the first new one.
      if (seen.at - last.at > 1) this.anchors.push({ at: seen.at - 0.5, offset: last.offset })
      this.anchors.push({ at: seen.at, offset: (seen.offset + offset) / 2 })
    } else {
      // The expectation was only a guess: the first real reading replaces it.
      this.anchors.splice(0, this.anchors.length, { at: seen.at, offset: (seen.offset + offset) / 2 })
      this.locked = true
    }
    return true
  }
}
