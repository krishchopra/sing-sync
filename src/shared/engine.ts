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
  /** Stops both sides and returns to talking. */
  stop(): void
  /** Position in the song as this person hears it right now. Cheap: called every frame. */
  positionMs(): number
  getSnapshot(): EngineSnapshot
  /** Called when the snapshot changes (not for position). Returns an unsubscribe function. */
  subscribe(listener: () => void): () => void
  setLevels(levels: Partial<Levels>): void
  /** Both voices and the track, lined up. Available once `duetReady`. */
  renderDuet(): Promise<AudioBuffer>
  dispose(): void
}

export interface EngineSnapshot {
  /** handover: the lead is passing between singers and nothing is due to be sung. */
  phase: 'idle' | 'starting' | 'singing' | 'handover' | 'finished'
  leader: Singer | null
  /** Measured network round trip, once known. */
  roundTripMs: number | null
  /** The full take from both sides has arrived. */
  duetReady: boolean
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
