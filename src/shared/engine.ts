import type { Singer, Song } from './song.ts'

/**
 * Contract between the app (src/app) and the singing engine (src/sync).
 *
 * The app owns the microphone, camera, RTCPeerConnection and UI.
 * The engine owns everything heard: the backing track, both voices, handovers,
 * harmony recordings and the final duet.
 */
export interface DuetEngine {
  /** One audio track to send to the partner: just the mic while talking, mic + backing track while leading. Never replaced. */
  readonly outgoing: MediaStream
  /** The partner's incoming audio. The engine plays it; the app keeps its video element muted. */
  setRemote(stream: MediaStream | null): void
  /** Replaces the microphone, e.g. after the user picks another device. */
  setMic(stream: MediaStream | null): void
  /** Call on both sides before start. `song` changes (parts, leaders) call this again. */
  load(song: Song, track: AudioBuffer): void
  /** Either side may call it. The engine starts the partner too, over `channel`. */
  start(): Promise<void>
  /** Stops both sides and returns to talking. During the duet it only ends playback; the recordings stay. */
  stop(): void
  /** Position in the song as this person hears it right now. Cheap: called every frame. */
  positionMs(): number
  getSnapshot(): EngineSnapshot
  /** Called when the snapshot changes (not for position). Returns an unsubscribe function. */
  subscribe(listener: () => void): () => void
  setLevels(levels: Partial<Levels>): void
  /** Both voices and the track, lined up. Available once `duetReady`. */
  renderDuet(): Promise<AudioBuffer>
  /** Plays the duet to both people at the same moment. `stop` ends it early. */
  playDuet(): Promise<void>
  /**
   * How long after a note is played this singer's own note comes back in: headphone delay plus
   * microphone delay. The engine starts from what the browser reports, which misses some devices
   * (Bluetooth especially). Pass a remembered or hand-set value, or null to trust the browser.
   */
  setVoiceLatency(ms: number | null): void
  /**
   * Plays a few chirps and times their return. The person holds a headphone against the microphone.
   * Applies and resolves with the result in ms, or null if it was not heard. Only while idle.
   */
  measureVoiceLatency(): Promise<number | null>
  /** Timing internals for explaining a failure. Not for the UI. */
  diagnostics(): EngineDiagnostics
  dispose(): void
}

export interface EngineDiagnostics {
  voiceLatencyMs: number
  /** How much later than the leader this device last heard the mix. */
  heardDelayMs: number | null
  /** Whether the partner's mix has been matched against the track, rather than guessed from the clock. */
  locked: boolean
  /** Confidence of the latest match: under 10 is not believed. */
  confidence: number | null
  handovers: { index: number; role: 'outgoing' | 'incoming'; predictedLoopMs?: number; actualLoopMs?: number }[]
  takes: { index: number; singer: Singer; sectionId: string; fromMs: number; toMs: number; ready: boolean }[]
  replaysPlayed: string[]
}

export interface EngineSnapshot {
  /**
   * handover: the lead is passing between singers and nothing is due to be sung.
   * duet: the finished recording is playing to both people.
   */
  phase: 'idle' | 'starting' | 'singing' | 'handover' | 'finished' | 'duet'
  leader: Singer | null
  /** Measured network round trip, once known. */
  roundTripMs: number | null
  /** The full take from both sides has arrived. */
  duetReady: boolean
  /** Headphone plus microphone delay in use, see setVoiceLatency. */
  voiceLatencyMs: number
  error: string | null
}

export interface Levels {
  /** 0 to 1 each. Local listening levels only. */
  track: number
  partner: number
  replayedHarmony: number
}

/** Reliable and ordered, over an RTCDataChannel. Any size: the app chunks large buffers. */
export interface PeerChannel {
  /** JSON-serializable value, or raw bytes. Queued until the partner is connected. */
  send(data: object | ArrayBuffer): void
  onMessage(listener: (data: unknown) => void): () => void
}

export interface EngineOptions {
  context: AudioContext
  me: Singer
  channel: PeerChannel
  /** For getStats() and receiver timing. Changes if the partner reconnects. */
  getPeerConnection(): RTCPeerConnection | null
}

/** src/sync/index.ts exports `createDuetEngine: CreateDuetEngine`. */
export type CreateDuetEngine = (options: EngineOptions) => DuetEngine
