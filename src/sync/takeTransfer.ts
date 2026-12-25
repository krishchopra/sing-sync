import type { EncodedTake } from './codec.ts'

/**
 * Moves recorded takes to the partner while the song is still going.
 *
 * Only a little is in flight at a time: the same ordered channel carries clock and handover messages,
 * which must not queue behind recordings.
 */
const CHUNK = 4096
const IN_FLIGHT = 12
const RESEND_AFTER = 6
const HEADER = 20

export interface ChunkAck {
  type: 'ack'
  run: number
  take: number
  chunk: number
}

interface Outgoing {
  buffer: ArrayBuffer
  take: number
  chunk: number
  urgent: boolean
  sentAt: number | null
}

export class TakeSender {
  private queue: Outgoing[] = []
  private send: (data: ArrayBuffer) => void

  constructor(send: (data: ArrayBuffer) => void) {
    this.send = send
  }

  /** Urgent takes are needed later in this song, so they pass the ones only the final duet needs. */
  add(run: number, take: number, { format, bytes }: EncodedTake, urgent: boolean): void {
    const total = Math.max(1, Math.ceil(bytes.length / CHUNK))
    const chunks = Array.from({ length: total }, (_, chunk): Outgoing => {
      const part = bytes.subarray(chunk * CHUNK, (chunk + 1) * CHUNK)
      const buffer = new ArrayBuffer(HEADER + part.length)
      new Uint32Array(buffer, 0, 5).set([run, take, chunk, total, format === 'opus' ? 1 : 0])
      new Uint8Array(buffer, HEADER).set(part)
      return { buffer, take, chunk, urgent, sentAt: null }
    })
    const at = urgent ? this.queue.findIndex((o) => !o.urgent && o.sentAt === null) : -1
    this.queue.splice(at < 0 ? this.queue.length : at, 0, ...chunks)
  }

  pump(now: number): void {
    for (const o of this.queue.slice(0, IN_FLIGHT)) {
      if (o.sentAt !== null && now - o.sentAt < RESEND_AFTER) continue
      o.sentAt = now
      this.send(o.buffer)
    }
  }

  acknowledged(ack: ChunkAck, now: number): void {
    this.queue = this.queue.filter((o) => o.take !== ack.take || o.chunk !== ack.chunk)
    this.pump(now)
  }
}

export class TakeReceiver {
  private parts = new Map<number, (Uint8Array | undefined)[]>()

  /** Returns the acknowledgement to send, and the take once it is whole. */
  receive(buffer: ArrayBuffer, run: number): { ack: ChunkAck; done?: EncodedTake & { take: number } } | null {
    if (buffer.byteLength < HEADER) return null
    const [sentRun, take, chunk, total, opus] = new Uint32Array(buffer, 0, 5)
    if (sentRun !== run) return null
    const ack: ChunkAck = { type: 'ack', run, take, chunk }
    const parts = this.parts.get(take) ?? new Array<Uint8Array | undefined>(total).fill(undefined)
    this.parts.set(take, parts)
    const isNew = !parts[chunk]
    parts[chunk] = new Uint8Array(buffer, HEADER)
    if (!isNew || parts.some((p) => !p)) return { ack }
    const bytes = new Uint8Array(parts.reduce((n, p) => n + p!.length, 0))
    let at = 0
    for (const p of parts) {
      bytes.set(p!, at)
      at += p!.length
    }
    return { ack, done: { take, format: opus ? 'opus' : 'pcm', bytes } }
  }
}
