import type { PeerChannel } from '../shared/engine.ts'

const CHUNK = 16 * 1024
const HIGH_WATER = 256 * 1024

type Signal = { description?: RTCSessionDescriptionInit; candidate?: RTCIceCandidateInit | null }

export interface PeerOptions {
  /** One of the two must give way when both negotiate at once. */
  polite: boolean
  iceServers: RTCIceServer[]
  /** Lets the engine adjust the audio codec settings. */
  tuneSdp?: (sdp: string) => string
  signal(data: Signal): void
  onStream(stream: MediaStream): void
  onState(state: RTCPeerConnectionState): void
}

/** One call to one partner. Thrown away and rebuilt when the partner reloads their page. */
export class Peer {
  readonly pc: RTCPeerConnection
  private small: RTCDataChannel
  private bulk: RTCDataChannel
  private bulkQueue: (string | ArrayBuffer)[] = []
  private smallQueue: string[] = []
  private incoming: { size: number; kind: string; chunks: ArrayBuffer[]; got: number } | null = null
  private makingOffer = false
  private early: RTCIceCandidateInit[] = []
  private ignoreOffer = false
  private signalChain: Promise<void> = Promise.resolve()
  private listeners: Set<(data: unknown) => void>
  private options: PeerOptions

  constructor(options: PeerOptions, listeners: Set<(data: unknown) => void>) {
    this.options = options
    this.listeners = listeners
    const pc = (this.pc = new RTCPeerConnection({ iceServers: options.iceServers, bundlePolicy: 'max-bundle' }))

    // Two channels, so a long recording never holds up a clock message.
    this.small = pc.createDataChannel('messages', { negotiated: true, id: 0 })
    this.bulk = pc.createDataChannel('recordings', { negotiated: true, id: 1 })
    this.bulk.binaryType = 'arraybuffer'
    this.bulk.bufferedAmountLowThreshold = CHUNK * 4
    this.small.onopen = () => this.flushSmall()
    this.bulk.onopen = this.bulk.onbufferedamountlow = () => this.flushBulk()
    this.small.onmessage = (e) => this.deliver(JSON.parse(e.data))
    this.bulk.onmessage = (e) => this.receiveBulk(e.data)

    pc.onicecandidate = ({ candidate }) => options.signal({ candidate: candidate?.toJSON() ?? null })
    pc.onnegotiationneeded = async () => {
      // One side opens the call. If both did, the candidates sent with the losing offer would be lost.
      // Anything the first exchange leaves out (say, only one of us has a camera) fires this again.
      if (options.polite && !pc.remoteDescription) return
      try {
        this.makingOffer = true
        await this.setLocal()
      } catch (error) {
        if (pc.signalingState !== 'closed') console.error('Could not start the call', error)
      } finally {
        this.makingOffer = false
      }
    }
    pc.ontrack = ({ streams }) => streams[0] && options.onStream(streams[0])
    pc.onconnectionstatechange = () => {
      options.onState(pc.connectionState)
      if (pc.connectionState === 'failed') pc.restartIce()
    }
  }

  private async setLocal() {
    await this.pc.setLocalDescription()
    const { type, sdp } = this.pc.localDescription!
    this.options.signal({ description: { type, sdp } })
  }

  /** Perfect negotiation. Signals are handled strictly one after another. */
  receiveSignal(data: Signal) {
    this.signalChain = this.signalChain.then(async () => {
      const { pc } = this
      if (pc.signalingState === 'closed') return
      try {
        if (data.description) {
          const collision = data.description.type === 'offer' && (this.makingOffer || pc.signalingState !== 'stable')
          this.ignoreOffer = !this.options.polite && collision
          if (this.ignoreOffer) return
          // What we put in the *remote* description is what our own encoder obeys.
          const sdp = data.description.sdp ?? ''
          await pc.setRemoteDescription({ type: data.description.type, sdp: this.options.tuneSdp?.(sdp) ?? sdp })
          if (data.description.type === 'offer') await this.setLocal()
          for (const c of this.early.splice(0)) await pc.addIceCandidate(c)
        } else if (data.candidate) {
          if (pc.remoteDescription) await pc.addIceCandidate(data.candidate)
          else this.early.push(data.candidate)
        }
      } catch (error) {
        if (!this.ignoreOffer) console.error('Call setup problem', error)
      }
    })
  }

  send(data: object | ArrayBuffer) {
    if (data instanceof ArrayBuffer) return this.queueBulk('bytes', data)
    const text = JSON.stringify(data)
    if (text.length > CHUNK) {
      const bytes = new TextEncoder().encode(text)
      return this.queueBulk('json', bytes.buffer)
    }
    this.smallQueue.push(text)
    this.flushSmall()
  }

  private flushSmall() {
    while (this.small.readyState === 'open' && this.smallQueue.length) this.small.send(this.smallQueue.shift()!)
  }

  private queueBulk(kind: string, buffer: ArrayBuffer) {
    this.bulkQueue.push(JSON.stringify({ kind, size: buffer.byteLength }))
    for (let i = 0; i < buffer.byteLength; i += CHUNK) this.bulkQueue.push(buffer.slice(i, i + CHUNK))
    this.flushBulk()
  }

  private flushBulk() {
    while (this.bulk.readyState === 'open' && this.bulkQueue.length && this.bulk.bufferedAmount < HIGH_WATER)
      this.bulk.send(this.bulkQueue.shift() as ArrayBuffer)
  }

  private receiveBulk(data: string | ArrayBuffer) {
    if (typeof data === 'string') this.incoming = { ...JSON.parse(data), chunks: [], got: 0 }
    else if (this.incoming) {
      this.incoming.chunks.push(data)
      this.incoming.got += data.byteLength
    }
    const inc = this.incoming
    if (!inc || inc.got < inc.size) return
    this.incoming = null
    const whole = new Uint8Array(inc.size)
    let at = 0
    for (const c of inc.chunks) {
      whole.set(new Uint8Array(c), at)
      at += c.byteLength
    }
    this.deliver(inc.kind === 'json' ? JSON.parse(new TextDecoder().decode(whole)) : whole.buffer)
  }

  /** Whether the call goes straight to the partner or through the relay. null until known. */
  async route(): Promise<'direct' | 'relay' | null> {
    const stats = [...(await this.pc.getStats()).values()]
    const transport = stats.find((s) => s.type === 'transport')
    const pair = stats.find((s) => s.type === 'candidate-pair' && (transport?.selectedCandidatePairId ? s.id === transport.selectedCandidatePairId : s.nominated && s.state === 'succeeded'))
    if (!pair) return null
    const relayed = stats.some((s) => (s.id === pair.localCandidateId || s.id === pair.remoteCandidateId) && s.candidateType === 'relay')
    return relayed ? 'relay' : 'direct'
  }

  private deliver(data: unknown) {
    for (const listener of [...this.listeners]) listener(data)
  }

  close() {
    this.pc.onconnectionstatechange = null
    this.pc.close()
  }
}

/** The engine's view of the partner. It outlives any single connection. */
export class PartnerChannel implements PeerChannel {
  readonly listeners = new Set<(data: unknown) => void>()
  private waiting: (object | ArrayBuffer)[] = []
  private peer: Peer | null = null

  setPeer(peer: Peer | null) {
    this.peer = peer
    if (peer) for (const data of this.waiting.splice(0)) peer.send(data)
  }

  send(data: object | ArrayBuffer) {
    if (this.peer) this.peer.send(data)
    else this.waiting.push(data)
  }

  onMessage(listener: (data: unknown) => void) {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }
}
