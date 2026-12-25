import type { ClientMessage, ServerMessage } from '../shared/protocol.ts'

/** A WebSocket that reconnects by itself and rejoins the room each time. */
export class RoomSocket {
  private ws: WebSocket | null = null
  private queue: ClientMessage[] = []
  private joined = false
  private closed = false
  private retry = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private join: Extract<ClientMessage, { type: 'join' }>
  private onMessage: (m: ServerMessage) => void
  private onOnline: (online: boolean) => void

  constructor(
    join: Extract<ClientMessage, { type: 'join' }>,
    onMessage: (m: ServerMessage) => void,
    onOnline: (online: boolean) => void,
  ) {
    this.join = join
    this.onMessage = onMessage
    this.onOnline = onOnline
    this.connect()
  }

  private connect() {
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`)
    this.ws = ws
    ws.onopen = () => ws.send(JSON.stringify(this.join))
    ws.onmessage = (e) => {
      const msg: ServerMessage = JSON.parse(e.data)
      if (msg.type === 'joined') {
        this.retry = 0
        this.joined = true
        this.join = { ...this.join, create: true, seat: msg.me }
        this.onOnline(true)
        this.onMessage(msg)
        for (const m of this.queue.splice(0)) ws.send(JSON.stringify(m))
        return
      }
      if (msg.type === 'refused') this.close()
      this.onMessage(msg)
    }
    ws.onclose = () => {
      this.joined = false
      if (this.closed) return
      this.onOnline(false)
      this.timer = setTimeout(() => this.connect(), Math.min(8000, 400 * 2 ** this.retry++))
    }
  }

  send(message: ClientMessage) {
    if (this.joined && this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(message))
    else if (!this.closed) this.queue.push(message)
  }

  close() {
    this.closed = true
    clearTimeout(this.timer)
    this.ws?.close()
  }
}
