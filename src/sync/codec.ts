import { decimate, findSound } from './align.ts'
import { TAKE_RATE } from './recording.ts'

/** Raw audio is the fallback for browsers without WebCodecs. It is about eight times larger. */
export type TakeFormat = 'pcm' | 'opus'

export interface EncodedTake {
  format: TakeFormat
  bytes: Uint8Array<ArrayBuffer>
}

const CONFIG = { codec: 'opus', sampleRate: TAKE_RATE, numberOfChannels: 1 }
const FRAME = 960
/** A chirp and a short silence travel in front of the voice. */
const MARK = Math.round(0.06 * TAKE_RATE)
const LEAD = FRAME * 5

/**
 * Encoders add a few milliseconds of delay, and browsers differ in how much of it they remove. Finding
 * a known sound in the decoded audio gives the voice's exact place without trusting any of them.
 */
const mark = Float32Array.from({ length: MARK }, (_, i) => {
  const t = i / TAKE_RATE
  return 0.4 * Math.sin(2 * Math.PI * (300 * t + 25000 * t * t)) * Math.sin((Math.PI * i) / MARK)
})

export async function canUseOpus(): Promise<boolean> {
  if (typeof AudioEncoder === 'undefined' || typeof AudioDecoder === 'undefined') return false
  try {
    const [e, d] = await Promise.all([AudioEncoder.isConfigSupported(CONFIG), AudioDecoder.isConfigSupported(CONFIG)])
    return !!e.supported && !!d.supported
  } catch {
    return false
  }
}

export function packPcm(audio: Float32Array): EncodedTake {
  const pcm = Int16Array.from(audio, (v) => Math.round(Math.max(-1, Math.min(1, v)) * 32767))
  return { format: 'pcm', bytes: new Uint8Array(pcm.buffer) }
}

export async function encodeTake(audio: Float32Array, opus: boolean): Promise<EncodedTake> {
  if (!opus) return packPcm(audio)
  try {
    return await encodeOpus(audio)
  } catch {
    return packPcm(audio)
  }
}

async function encodeOpus(audio: Float32Array): Promise<EncodedTake> {
  const packets: Uint8Array[] = []
  let failure: unknown = null
  const encoder = new AudioEncoder({
    output(chunk) {
      const data = new Uint8Array(chunk.byteLength)
      chunk.copyTo(data)
      packets.push(data)
    },
    error: (e) => (failure = e),
  })
  encoder.configure({ ...CONFIG, bitrate: 96000 })
  // Two spare frames at the end push the last of the voice out of the encoder.
  const frames = Math.ceil((LEAD + audio.length) / FRAME) + 2
  const data = new Float32Array(frames * FRAME)
  data.set(mark)
  data.set(audio, LEAD)
  const whole = new AudioData({
    format: 'f32-planar', sampleRate: TAKE_RATE, numberOfFrames: data.length, numberOfChannels: 1, timestamp: 0, data,
  })
  encoder.encode(whole)
  whole.close()
  await encoder.flush()
  encoder.close()
  if (failure) throw failure

  // Each packet is preceded by its length.
  const bytes = new Uint8Array(4 + packets.reduce((n, p) => n + 2 + p.length, 0))
  const view = new DataView(bytes.buffer)
  view.setUint32(0, audio.length)
  let at = 4
  for (const p of packets) {
    view.setUint16(at, p.length)
    bytes.set(p, at + 2)
    at += 2 + p.length
  }
  return { format: 'opus', bytes }
}

export async function decodeTake({ format, bytes }: EncodedTake): Promise<Float32Array<ArrayBuffer>> {
  if (format === 'pcm') return Float32Array.from(new Int16Array(bytes.buffer), (v) => v / 32767)

  const parts: Float32Array[] = []
  let failure: unknown = null
  const decoder = new AudioDecoder({
    output(data) {
      const part = new Float32Array(data.numberOfFrames)
      data.copyTo(part, { planeIndex: 0, format: 'f32-planar' })
      parts.push(part)
      data.close()
    },
    error: (e) => (failure = e),
  })
  decoder.configure(CONFIG)
  const view = new DataView(bytes.buffer)
  const length = view.getUint32(0)
  let timestamp = 0
  for (let at = 4; at < bytes.length; ) {
    const size = view.getUint16(at)
    decoder.decode(new EncodedAudioChunk({ type: 'key', timestamp, data: bytes.subarray(at + 2, at + 2 + size) }))
    timestamp += (FRAME / TAKE_RATE) * 1e6
    at += 2 + size
  }
  await decoder.flush()
  decoder.close()
  if (failure) throw failure

  const all = new Float32Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const p of parts) {
    all.set(p, at)
    at += p.length
  }
  const factor = 4
  const found = findSound(decimate(mark, factor), decimate(all.subarray(0, LEAD), factor))
  const start = Math.round((found?.position ?? 0) * factor) + LEAD
  const audio = new Float32Array(length)
  audio.set(all.subarray(start, start + length))
  return audio
}
