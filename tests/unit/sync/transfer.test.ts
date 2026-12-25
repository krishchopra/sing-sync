import { describe, expect, it } from 'vitest'
import { tuneOpusSdp } from '../../../src/sync/media.ts'
import { TakeReceiver, TakeSender } from '../../../src/sync/takeTransfer.ts'
import { tune } from './helpers.ts'

describe('sending takes', () => {
  it('arrives whole despite lost chunks, with little in flight at once', () => {
    const wire: ArrayBuffer[] = []
    const sender = new TakeSender((b) => wire.push(b))
    const receiver = new TakeReceiver()
    const audio = tune(2)
    sender.add(7, 3, audio)
    sender.add(7, 4, audio.subarray(0, 100))
    const done = new Map<number, Float32Array>()
    let most = 0
    let count = 0
    for (let now = 0; now < 200 && done.size < 2; now++) {
      sender.pump(now)
      most = Math.max(most, wire.length)
      for (const chunk of wire.splice(0)) {
        if (count++ % 5 === 0) continue
        const got = receiver.receive(chunk, 7)!
        if (got.done) done.set(got.done.take, got.done.audio)
        sender.acknowledged(got.ack, now)
      }
    }
    expect(most).toBeLessThanOrEqual(8)
    expect(done.get(4)).toHaveLength(100)
    const copy = done.get(3)!
    expect(copy).toHaveLength(audio.length)
    expect(Math.max(...copy.map((v, i) => Math.abs(v - audio[i])))).toBeLessThan(1e-4)
  })

  it('ignores recordings from an earlier attempt', () => {
    const wire: ArrayBuffer[] = []
    const sender = new TakeSender((b) => wire.push(b))
    sender.add(1, 0, new Float32Array(10))
    sender.pump(0)
    expect(new TakeReceiver().receive(wire[0], 2)).toBeNull()
  })
})

describe('call settings', () => {
  const line = 'm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=rtpmap:111 opus/48000/2\r\n'
  it('asks for music quality and keeps what was there', () => {
    const out = tuneOpusSdp(`${line}a=fmtp:111 minptime=10;useinbandfec=1\r\na=rtcp-mux\r\n`)
    expect(out).toContain('a=fmtp:111 minptime=10;useinbandfec=1;stereo=1;')
    expect(out).toContain('usedtx=0\r\na=rtcp-mux')
  })
  it('adds the line when missing and leaves other codecs alone', () => {
    expect(tuneOpusSdp(line)).toContain('opus/48000/2\r\na=fmtp:111 stereo=1')
    expect(tuneOpusSdp('m=video 9\r\n')).toBe('m=video 9\r\n')
  })
})
