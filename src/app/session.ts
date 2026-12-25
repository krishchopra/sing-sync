import type { CreateDuetEngine, DuetEngine, EngineSnapshot, Levels } from '../shared/engine.ts'
import type { Person, RoomState, ServerMessage } from '../shared/protocol.ts'
import { other, type Singer, type Song } from '../shared/song.ts'
import { forSeat, getSong, saveSong, type SavedSong } from './library.ts'
import { micProblem, openCamera, openMic } from './media.ts'
import { PartnerChannel, Peer } from './peer.ts'
import { RoomSocket } from './roomSocket.ts'
import { initialSong } from './songs.ts'
import { createStandInEngine } from './standInEngine.ts'

const createEngine: CreateDuetEngine = createStandInEngine

export interface SessionState {
  status: 'joining' | 'in-room' | 'refused'
  refusal: 'full' | 'not-found' | 'replaced' | null
  me: Singer
  room: RoomState | null
  /** Our own connection to the server. */
  online: boolean
  call: 'waiting' | 'connecting' | 'connected' | 'lost'
  localVideo: MediaStream | null
  remoteVideo: MediaStream | null
  micOn: boolean
  cameraOn: boolean
  hasCamera: boolean
  headphones: boolean
  track: 'none' | 'loading' | 'ready' | 'failed'
  engine: EngineSnapshot
  duet: 'silent' | 'preparing' | 'playing'
  notice: string | null
}

const idle: EngineSnapshot = { phase: 'idle', leader: null, roundTripMs: null, duetReady: false, error: null }

function seatToken(): string {
  const key = 'sing-sync-token'
  let token = sessionStorage.getItem(key)
  if (!token) sessionStorage.setItem(key, (token = crypto.randomUUID()))
  return token
}

/** Everything about being in one room. React only reads its state and calls its methods. */
export class Session {
  private state: SessionState = {
    status: 'joining', refusal: null, me: 'A', room: null, online: false, call: 'waiting',
    localVideo: null, remoteVideo: null, micOn: true, cameraOn: true, hasCamera: false, headphones: true,
    track: 'none', engine: idle, duet: 'silent', notice: null,
  }
  private listeners = new Set<() => void>()
  private token = seatToken()
  private pageId = crypto.randomUUID()
  private socket!: RoomSocket
  private channel = new PartnerChannel()
  private engine: DuetEngine | null = null
  private peer: Peer | null = null
  private peerFor: string | null = null
  private outgoing = new MediaStream()
  private mic: MediaStream | null = null
  private loadedRevision = -1
  private tracks = new Map<string, Promise<AudioBuffer>>()
  private duetSource: AudioBufferSourceNode | null = null
  private left = false
  private context: AudioContext

  private constructor(context: AudioContext) {
    this.context = context
  }

  /** Must be called from a click, so the browser lets us play sound. Throws a readable message if there's no microphone. */
  static async join(options: { room: string; name: string; create: boolean }): Promise<Session> {
    const context = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 })
    const resumed = context.resume()
    const session = new Session(context)
    try {
      session.mic = await openMic(true)
    } catch (error) {
      void context.close()
      throw new Error(micProblem(error))
    }
    await resumed
    try {
      const camera = await openCamera()
      session.outgoing.addTrack(camera.getVideoTracks()[0])
      session.patch({ localVideo: camera, hasCamera: true })
    } catch {
      session.patch({ hasCamera: false, cameraOn: false })
    }
    session.socket = new RoomSocket(
      { type: 'join', room: options.room, name: options.name, create: options.create, token: session.token, pageId: session.pageId },
      (m) => session.receive(m),
      (online) => session.patch({ online }),
    )
    return session
  }

  // ------------------------------------------------------------------ for React
  getState = () => this.state
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => void this.listeners.delete(listener)
  }
  private patch(p: Partial<SessionState>) {
    this.state = { ...this.state, ...p }
    this.listeners.forEach((l) => l())
  }

  get partner(): Person | null {
    return this.state.room?.people[other(this.state.me)] ?? null
  }

  positionMs(): number {
    return this.engine?.positionMs() ?? 0
  }

  // ------------------------------------------------------------------ room
  private receive(msg: ServerMessage) {
    if (this.left) return
    if (msg.type === 'refused') {
      this.patch({ status: 'refused', refusal: msg.reason })
      this.closeCall()
    } else if (msg.type === 'joined') {
      const firstTime = !this.engine
      this.patch({ status: 'in-room', me: msg.me })
      if (firstTime) this.createEngine()
      const song = this.state.room?.song
      this.useRoom(msg.room)
      if (!msg.room.song && (song || msg.me === 'A')) void this.offerFirstSong(song)
      else if (this.state.track === 'ready' && msg.room.song) this.socket.send({ type: 'ready', audioUrl: msg.room.song.audioUrl })
    } else if (msg.type === 'room') {
      this.useRoom(msg.room)
    } else if (msg.type === 'signal' && msg.from === this.peerFor) {
      this.peer?.receiveSignal(msg.data as Parameters<Peer['receiveSignal']>[0])
    }
  }

  private useRoom(room: RoomState) {
    this.patch({ room })
    const partner = this.partner
    if (partner && partner.pageId !== this.peerFor && partner.online) this.openCall(partner.pageId)
    else if (partner && !partner.online && this.state.call !== 'connected') this.patch({ call: 'waiting' })
    void this.loadSong(room)
  }

  // ------------------------------------------------------------------ engine
  private createEngine() {
    const engine = createEngine({
      context: this.context,
      me: this.state.me,
      channel: this.channel,
      getPeerConnection: () => this.peer?.pc ?? null,
    })
    this.engine = engine
    engine.setMic(this.mic)
    this.outgoing.addTrack(engine.outgoing.getAudioTracks()[0])
    engine.subscribe(() => {
      const snapshot = engine.getSnapshot()
      if (snapshot.phase === 'starting' || snapshot.phase === 'singing') this.silenceDuet()
      this.patch({ engine: snapshot })
    })
    this.channel.onMessage((m) => {
      const type = (m as { type?: string } | null)?.type
      if (type === 'app:play-duet') void this.playDuet(false)
      if (type === 'app:stop-duet') this.silenceDuet()
    })
  }

  private loadTrack(url: string): Promise<AudioBuffer> {
    let track = this.tracks.get(url)
    if (!track) {
      track = fetch(url).then(async (r) => {
        if (!r.ok) throw new Error(`${r.status}`)
        return this.context.decodeAudioData(await r.arrayBuffer())
      })
      track.catch(() => this.tracks.delete(url))
      // Decoded audio is large, so keep only the current song.
      this.tracks.clear()
      this.tracks.set(url, track)
    }
    return track
  }

  private async loadSong(room: RoomState) {
    const { song, songRevision } = room
    if (!song || songRevision === this.loadedRevision) return
    this.loadedRevision = songRevision
    void this.remember(song)
    if (!this.tracks.has(song.audioUrl)) this.patch({ track: 'loading' })
    try {
      const track = await this.loadTrack(song.audioUrl)
      if (this.left || this.loadedRevision !== songRevision) return
      this.engine!.load(song, track)
      this.patch({ track: 'ready' })
      this.socket.send({ type: 'ready', audioUrl: song.audioUrl })
    } catch {
      if (this.loadedRevision === songRevision) this.patch({ track: 'failed' })
    }
  }

  retryTrack() {
    this.loadedRevision = -1
    if (this.state.room) void this.loadSong(this.state.room)
  }

  setSong(song: Song) {
    this.socket.send({ type: 'set-song', song })
  }

  private async offerFirstSong(ours: Song | null | undefined) {
    // An uploaded track is gone if the server restarted, so its owner has to share it again.
    const reusable = ours && !ours.audioUrl.startsWith('/api/') ? ours : initialSong()
    const saved = await getSong(reusable.id)
    if (!this.state.room?.song) this.setSong(saved && !ours ? forSeat(saved, this.state.me) : reusable)
  }

  /** Shares a remembered song with the room, with the parts as we last left them. */
  async useSaved(saved: SavedSong) {
    const { me } = this.state
    const song = forSeat(saved, me)
    const audioUrl = saved.file ? await this.uploadAudio(saved.file) : song.audioUrl
    await saveSong({ id: song.id, song, file: saved.file, me })
    this.setSong({ ...song, audioUrl })
  }

  /** Part choices are remembered for songs that are already in this device's library, whoever made them. */
  private async remember(song: Song) {
    const saved = await getSong(song.id)
    if (saved || song.audioUrl.startsWith('/songs/')) await saveSong({ id: song.id, song, file: saved?.file ?? null, me: this.state.me })
  }

  decode(bytes: ArrayBuffer): Promise<AudioBuffer> {
    return this.context.decodeAudioData(bytes)
  }

  get audioContext() {
    return this.context
  }

  async uploadAudio(file: File): Promise<string> {
    const res = await fetch(`/api/rooms/${this.state.room!.code}/audio`, {
      method: 'PUT',
      headers: { 'content-type': file.type || 'application/octet-stream', 'x-room-token': this.token },
      body: file,
    })
    if (!res.ok) throw new Error(res.status === 413 ? 'That file is over 40 MB. Try an MP3 or M4A version.' : 'The song could not be shared. Try again.')
    return (await res.json()).audioUrl
  }

  // ------------------------------------------------------------------ call
  private openCall(pageId: string) {
    this.closeCall()
    this.peerFor = pageId
    this.patch({ call: 'connecting' })
    const peer = new Peer(
      {
        polite: this.state.me === 'B',
        iceServers: this.state.room!.iceServers,
        signal: (data) => this.socket.send({ type: 'signal', to: pageId, data }),
        onStream: (stream) => {
          this.engine?.setRemote(stream)
          this.patch({ remoteVideo: stream })
          stream.onremovetrack = () => this.patch({ remoteVideo: stream })
        },
        onState: (state) => {
          if (state === 'connected') this.patch({ call: 'connected' })
          else if (state === 'connecting' && this.state.call !== 'connected') this.patch({ call: 'connecting' })
          else if (state === 'disconnected' || state === 'failed') this.patch({ call: this.partner?.online ? 'lost' : 'waiting' })
        },
      },
      this.channel.listeners,
    )
    this.peer = peer
    for (const track of this.outgoing.getTracks()) {
      const sender = peer.pc.addTrack(track, this.outgoing)
      if (track.kind === 'audio') preferVoiceQuality(sender)
    }
    this.channel.setPeer(peer)
  }

  private closeCall() {
    this.channel.setPeer(null)
    this.peer?.close()
    this.peer = null
    this.peerFor = null
    this.engine?.setRemote(null)
    this.patch({ call: 'waiting', remoteVideo: null })
  }

  // ------------------------------------------------------------------ controls
  toggleMic() {
    const micOn = !this.state.micOn
    this.mic?.getAudioTracks().forEach((t) => (t.enabled = micOn))
    this.patch({ micOn })
  }

  toggleCamera() {
    const cameraOn = !this.state.cameraOn
    this.state.localVideo?.getVideoTracks().forEach((t) => (t.enabled = cameraOn))
    this.patch({ cameraOn })
  }

  async setHeadphones(headphones: boolean) {
    this.patch({ headphones })
    try {
      const mic = await openMic(headphones)
      this.mic?.getTracks().forEach((t) => t.stop())
      this.mic = mic
      mic.getAudioTracks().forEach((t) => (t.enabled = this.state.micOn))
      this.engine?.setMic(mic)
    } catch (error) {
      this.patch({ notice: micProblem(error) })
    }
  }

  setLevels(levels: Partial<Levels>) {
    this.engine?.setLevels(levels)
  }

  async start() {
    this.stopDuet()
    this.patch({ notice: null })
    try {
      await this.context.resume()
      await this.engine?.start()
    } catch (error) {
      console.error(error)
      this.patch({ notice: 'The song did not start. Check that you are both still connected, then try again.' })
    }
  }

  stop() {
    this.engine?.stop()
  }

  dismissNotice() {
    this.patch({ notice: null })
  }

  /** Plays the finished take for both people at about the same moment. */
  async playDuet(tellPartner = true) {
    if (!this.engine || this.state.duet !== 'silent') return
    if (tellPartner) this.channel.send({ type: 'app:play-duet' })
    this.patch({ duet: 'preparing' })
    try {
      const buffer = await this.engine.renderDuet()
      if ((this.state.duet as string) !== 'preparing') return
      const source = new AudioBufferSourceNode(this.context, { buffer })
      source.connect(this.context.destination)
      source.onended = () => this.duetSource === source && this.silenceDuet()
      source.start()
      this.duetSource = source
      this.duetStartedAt = this.context.currentTime
      this.patch({ duet: 'playing' })
    } catch (error) {
      console.error(error)
      this.patch({ duet: 'silent', notice: 'The duet could not be played. Give it a few seconds, then try again.' })
    }
  }
  private duetStartedAt = 0

  duetPositionMs(): number {
    return this.duetSource ? (this.context.currentTime - this.duetStartedAt) * 1000 : 0
  }

  stopDuet() {
    if (this.state.duet === 'silent') return
    this.channel.send({ type: 'app:stop-duet' })
    this.silenceDuet()
  }

  private silenceDuet() {
    if (this.state.duet === 'silent') return
    const source = this.duetSource
    this.duetSource = null
    source?.stop()
    this.patch({ duet: 'silent' })
  }

  async renderDuet(): Promise<AudioBuffer> {
    return this.engine!.renderDuet()
  }

  leave() {
    if (this.left) return
    this.left = true
    this.silenceDuet()
    this.socket.close()
    this.closeCall()
    this.engine?.dispose()
    this.mic?.getTracks().forEach((t) => t.stop())
    this.state.localVideo?.getTracks().forEach((t) => t.stop())
    void this.context.close()
  }
}

/** The leader's audio carries a voice and a backing track, so it comes before the picture. */
function preferVoiceQuality(sender: RTCRtpSender) {
  const params = sender.getParameters()
  if (!params.encodings?.length) return
  params.encodings[0].priority = 'high'
  params.encodings[0].networkPriority = 'high'
  sender.setParameters(params).catch(() => {})
}
