import type { Singer, Song } from './song.ts'

/** Browser to server, over the WebSocket at /ws. */
export type ClientMessage =
  /** `token` survives a page refresh and keeps the seat. `pageId` is new on every page load.
   *  `seat` is set when rejoining, in case the server restarted and forgot who was who. */
  | { type: 'join'; room: string; name: string; token: string; pageId: string; create?: boolean; seat?: Singer }
  | { type: 'signal'; to: string; data: unknown }
  | { type: 'set-song'; song: Song }
  /** The audio for this revision of the song is decoded and ready to play. */
  | { type: 'ready'; audioUrl: string }
  | { type: 'ping' }

/** Server to browser. */
export type ServerMessage =
  | { type: 'joined'; me: Singer; room: RoomState }
  | { type: 'room'; room: RoomState }
  | { type: 'signal'; from: string; data: unknown }
  | { type: 'refused'; reason: 'full' | 'not-found' | 'replaced' }

export interface Person {
  name: string
  pageId: string
  online: boolean
  /** audioUrl this person has loaded, or null. */
  loaded: string | null
}

export interface RoomState {
  code: string
  people: Record<Singer, Person | null>
  song: Song | null
  /** Goes up on every song change, so late echoes can be told apart. */
  songRevision: number
  iceServers: { urls: string | string[]; username?: string; credential?: string }[]
}

export const MAX_AUDIO_BYTES = 40 * 1024 * 1024
