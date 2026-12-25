/**
 * Moves recorded takes to the partner while the song is still going.
 *
 * Only a few chunks are in flight at a time: the same ordered channel carries clock and handover
 * messages, which must not queue behind megabytes of audio.
 */
const CHUNK = 8192
const IN_FLIGHT = 4
const RESEND_AFTER = 6
const HEADER = 16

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
  sentAt: number | null
}

export class TakeSender {
  private queue: Outgoing[] = []
  private send: (data: ArrayBuffer) => void

  constructor(send: (data: ArrayBuffer) => void) {
    this.send = send
  }

  add(run: number, take: number, audio: Float32Array): void {
    const total = Math.max(1, Math.ceil(audio.length / CHUNK))
    for (let chunk = 0; chunk < total; chunk++) {
      const part = audio.subarray(chunk * CHUNK, (chunk + 1) * CHUNK)
      const buffer = new ArrayBuffer(HEADER + part.length * 2)
      new Uint32Array(buffer, 0, 4).set([run, take, chunk, total])
      const pcm = new Int16Array(buffer, HEADER)
      part.forEach((v, i) => (pcm[i] = Math.round(Math.max(-1, Math.min(1, v)) * 32767)))
      this.queue.push({ buffer, take, chunk, sentAt: null })
    }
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
  private parts = new Map<number, (Int16Array | undefined)[]>()

  /** Returns the acknowledgement to send, and the audio once a take is whole. */
  receive(buffer: ArrayBuffer, run: number): { ack: ChunkAck; done?: { take: number; audio: Float32Array<ArrayBuffer> } } | null {
    if (buffer.byteLength < HEADER) return null
    const [sentRun, take, chunk, total] = new Uint32Array(buffer, 0, 4)
    if (sentRun !== run) return null
    const ack: ChunkAck = { type: 'ack', run, take, chunk }
    const parts = this.parts.get(take) ?? new Array<Int16Array | undefined>(total).fill(undefined)
    this.parts.set(take, parts)
    const isNew = !parts[chunk]
    parts[chunk] = new Int16Array(buffer, HEADER)
    if (!isNew || parts.some((p) => !p)) return { ack }
    const audio = new Float32Array(parts.reduce((n, p) => n + p!.length, 0))
    let at = 0
    for (const p of parts) for (const v of p!) audio[at++] = v / 32767
    return { ack, done: { take, audio } }
  }
}
