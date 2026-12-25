import { randomBytes } from 'node:crypto'
import type { IncomingMessage, Server, ServerResponse } from 'node:http'
import { WebSocketServer, type WebSocket } from 'ws'
import { MAX_AUDIO_BYTES, type ClientMessage, type RoomState, type ServerMessage } from '../src/shared/protocol.ts'
import { other, type Singer, type Song } from '../src/shared/song.ts'
import { parseSong } from './validate.ts'

interface Seat {
  name: string
  token: string
  pageId: string
  loaded: string | null
  socket: WebSocket | null
}

interface Room {
  code: string
  seats: Record<Singer, Seat | null>
  song: Song | null
  songRevision: number
  audio: { id: string; type: string; bytes: Buffer } | null
  emptySince: number | null
}

const EMPTY_ROOM_TTL_MS = 60 * 60 * 1000
const MAX_ROOMS = 500
const HEARTBEAT_MS = 20_000
const ROOM_CODE = /^[a-z0-9]{4,32}$/

function iceServers(): RoomState['iceServers'] {
  const raw = process.env.ICE_SERVERS
  if (raw) {
    try {
      return JSON.parse(raw)
    } catch {
      console.error('ICE_SERVERS is not valid JSON, using the default STUN server')
    }
  }
  return [{ urls: 'stun:stun.l.google.com:19302' }]
}

/** Rooms live in memory: nothing sung or uploaded is written to disk. */
export function createRooms() {
  const rooms = new Map<string, Room>()
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1024 * 1024 })

  const send = (seat: Seat | null, message: ServerMessage) => {
    if (seat?.socket?.readyState === 1) seat.socket.send(JSON.stringify(message))
  }

  const publicState = (room: Room): RoomState => {
    const person = (s: Seat | null) => s && { name: s.name, pageId: s.pageId, online: s.socket !== null, loaded: s.loaded }
    return {
      code: room.code,
      people: { A: person(room.seats.A), B: person(room.seats.B) },
      song: room.song,
      songRevision: room.songRevision,
      iceServers: iceServers(),
    }
  }

  const broadcast = (room: Room) => {
    const message: ServerMessage = { type: 'room', room: publicState(room) }
    send(room.seats.A, message)
    send(room.seats.B, message)
  }

  function join(socket: WebSocket, msg: Extract<ClientMessage, { type: 'join' }>): { room: Room; me: Singer } | null {
    const refuse = (reason: 'full' | 'not-found') => {
      socket.send(JSON.stringify({ type: 'refused', reason } satisfies ServerMessage))
      return null
    }
    const code = String(msg.room).toLowerCase()
    if (!ROOM_CODE.test(code) || typeof msg.token !== 'string' || !msg.token) return refuse('not-found')
    let room = rooms.get(code)
    if (!room) {
      if (!msg.create || rooms.size >= MAX_ROOMS) return refuse('not-found')
      room = { code, seats: { A: null, B: null }, song: null, songRevision: 0, audio: null, emptySince: null }
      rooms.set(code, room)
    }
    const { A, B } = room.seats
    let me: Singer
    if (A?.token === msg.token) me = 'A'
    else if (B?.token === msg.token) me = 'B'
    else if ((msg.seat === 'A' || msg.seat === 'B') && !room.seats[msg.seat]) me = msg.seat
    else if (!A) me = 'A'
    else if (!B) me = 'B'
    // Someone who left for good (cleared their session) can take their seat back.
    else if (!B.socket) me = 'B'
    else if (!A.socket) me = 'A'
    else return refuse('full')

    const previous = room.seats[me]
    const pageId = String(msg.pageId).slice(0, 64)
    room.seats[me] = {
      name: String(msg.name).trim().slice(0, 40) || 'Friend',
      token: msg.token,
      pageId,
      loaded: previous?.pageId === pageId ? previous.loaded : null,
      socket,
    }
    if (previous?.socket && previous.socket !== socket) {
      if (previous.pageId !== pageId) previous.socket.send(JSON.stringify({ type: 'refused', reason: 'replaced' } satisfies ServerMessage))
      previous.socket.close()
    }
    room.emptySince = null
    send(room.seats[me], { type: 'joined', me, room: publicState(room) })
    send(room.seats[other(me)], { type: 'room', room: publicState(room) })
    return { room, me }
  }

  wss.on('connection', (socket) => {
    let at: { room: Room; me: Singer } | null = null
    let alive = true
    socket.on('pong', () => (alive = true))
    const heartbeat = setInterval(() => {
      if (!alive) return socket.terminate()
      alive = false
      socket.ping()
    }, HEARTBEAT_MS)

    socket.on('message', (raw) => {
      let msg: ClientMessage
      try {
        msg = JSON.parse(raw.toString())
      } catch {
        return
      }
      if (!msg || typeof msg !== 'object') return
      if (msg.type === 'join') {
        if (!at) at = join(socket, msg)
        return
      }
      if (!at) return
      const { room, me } = at
      const seat = room.seats[me]
      if (seat?.socket !== socket) return
      if (msg.type === 'signal') {
        const partner = room.seats[other(me)]
        if (partner?.pageId === msg.to) send(partner, { type: 'signal', from: seat.pageId, data: msg.data })
      } else if (msg.type === 'set-song') {
        const song = parseSong(msg.song, room.code)
        if (!song) return
        room.song = song
        room.songRevision++
        broadcast(room)
      } else if (msg.type === 'ready') {
        seat.loaded = String(msg.audioUrl).slice(0, 300)
        broadcast(room)
      }
    })

    socket.on('error', () => socket.terminate())
    socket.on('close', () => {
      clearInterval(heartbeat)
      if (!at) return
      const { room, me } = at
      if (room.seats[me]?.socket !== socket) return
      room.seats[me].socket = null
      if (!room.seats.A?.socket && !room.seats.B?.socket) room.emptySince = Date.now()
      broadcast(room)
    })
  })

  setInterval(() => {
    for (const [code, room] of rooms) if (room.emptySince && Date.now() - room.emptySince > EMPTY_ROOM_TTL_MS) rooms.delete(code)
  }, 60_000).unref()

  /** Handles /api/rooms/:code/audio. Returns false if the request is for something else. */
  function handleHttp(req: IncomingMessage, res: ServerResponse): boolean {
    const path = (req.url ?? '').split('?')[0]
    const match = /^\/api\/rooms\/([a-z0-9]+)\/audio(?:\/([a-z0-9]+))?$/.exec(path)
    if (!match) return false
    const room = rooms.get(match[1])
    const fail = (status: number, message: string) => {
      res.writeHead(status, { 'Content-Type': 'text/plain', Connection: 'close' }).end(message)
    }
    if (!room) return fail(404, 'No such room'), true

    if (req.method === 'PUT' && !match[2]) {
      const token = req.headers['x-room-token']
      if (!token || (room.seats.A?.token !== token && room.seats.B?.token !== token)) return fail(403, 'Not in this room'), true
      const chunks: Buffer[] = []
      let size = 0
      let refused = false
      req.on('data', (chunk: Buffer) => {
        if (refused) return
        size += chunk.length
        if (size > MAX_AUDIO_BYTES) {
          refused = true
          chunks.length = 0
          fail(413, 'That file is too large')
        } else chunks.push(chunk)
      })
      req.on('end', () => {
        if (refused) return
        const type = String(req.headers['content-type'] ?? '')
        room.audio = { id: randomBytes(8).toString('hex'), type: type.startsWith('audio/') ? type : 'application/octet-stream', bytes: Buffer.concat(chunks) }
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ audioUrl: `/api/rooms/${room.code}/audio/${room.audio.id}` }))
      })
      return true
    }
    if (req.method === 'GET' && room.audio && match[2] === room.audio.id) {
      res.writeHead(200, {
        'Content-Type': room.audio.type,
        'Content-Length': room.audio.bytes.length,
        'Cache-Control': 'private, max-age=3600',
        'X-Content-Type-Options': 'nosniff',
      }).end(room.audio.bytes)
      return true
    }
    return fail(404, 'Not found'), true
  }

  function attach(server: Server) {
    server.on('upgrade', (req, socket, head) => {
      if ((req.url ?? '').split('?')[0] !== '/ws') return
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req))
    })
  }

  return { attach, handleHttp }
}
