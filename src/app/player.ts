import { useEffect, useMemo, useState } from 'react'

/** Plays a track for this person only, for setting up lyrics. Never sent to the partner. */
export class LocalPlayer {
  private source: AudioBufferSourceNode | null = null
  private from = 0
  private at = 0
  playing = false
  onChange = () => {}
  private context: AudioContext
  private buffer: AudioBuffer

  constructor(context: AudioContext, buffer: AudioBuffer) {
    this.context = context
    this.buffer = buffer
  }

  positionMs(): number {
    const ms = this.playing ? this.from + (this.context.currentTime - this.at) * 1000 : this.from
    return Math.max(0, Math.min(ms, this.buffer.duration * 1000))
  }

  play(fromMs = this.positionMs()) {
    this.halt()
    const source = new AudioBufferSourceNode(this.context, { buffer: this.buffer })
    source.connect(this.context.destination)
    this.from = Math.max(0, fromMs)
    this.at = this.context.currentTime
    source.start(0, this.from / 1000)
    source.onended = () => this.source === source && this.pause()
    this.source = source
    this.playing = true
    this.onChange()
  }

  pause() {
    this.from = this.positionMs()
    this.halt()
    this.onChange()
  }

  private halt() {
    const source = this.source
    this.source = null
    this.playing = false
    source?.stop()
  }
}

export function useLocalPlayer(context: AudioContext, buffer: AudioBuffer): LocalPlayer {
  const player = useMemo(() => new LocalPlayer(context, buffer), [context, buffer])
  const [, redraw] = useState(0)
  useEffect(() => {
    player.onChange = () => redraw((n) => n + 1)
    return () => {
      player.onChange = () => {}
      player.pause()
    }
  }, [player])
  return player
}

/** Calls back on every animation frame. */
export function useFrame(callback: () => void) {
  useEffect(() => {
    let id = 0
    const loop = () => {
      callback()
      id = requestAnimationFrame(loop)
    }
    id = requestAnimationFrame(loop)
    return () => cancelAnimationFrame(id)
  })
}
