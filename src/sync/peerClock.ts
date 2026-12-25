/** Compares this computer's clock with the partner's, NTP style. Times are seconds. */
export class PeerClock {
  private samples: { trip: number; offset: number }[] = []

  /** Sent at `sent`, answered when the partner's clock read `theirs`, back at `received`. */
  add(sent: number, theirs: number, received: number): void {
    this.samples.push({ trip: received - sent, offset: theirs - (sent + received) / 2 })
    if (this.samples.length > 40) this.samples.shift()
  }

  /** The quickest exchange was the least held up, so it is the most truthful. */
  private get best() {
    return this.samples.length ? this.samples.reduce((a, b) => (b.trip < a.trip ? b : a)) : null
  }

  get roundTrip(): number | null {
    return this.best?.trip ?? null
  }

  toMine(theirs: number): number | null {
    return this.best ? theirs - this.best.offset : null
  }

  toTheirs(mine: number): number | null {
    return this.best ? mine + this.best.offset : null
  }
}
