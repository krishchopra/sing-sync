import type { DuetEngine, EngineOptions, EngineSnapshot } from '../shared/engine.ts'
import { leaderAt, type Song } from '../shared/song.ts'

/** Placeholder until src/sync is merged: plays the track on both sides and passes voices straight through. */
export function createStandInEngine({ context, channel }: EngineOptions): DuetEngine {
  const out = context.createMediaStreamDestination()
  let mic: MediaStreamAudioSourceNode | null = null
  let remote: MediaStreamAudioSourceNode | null = null
  let song: Song | null = null
  let track: AudioBuffer | null = null
  let source: AudioBufferSourceNode | null = null
  let startedAt = 0
  let timer: ReturnType<typeof setInterval> | undefined
  let snap: EngineSnapshot = { phase: 'idle', leader: null, roundTripMs: null, duetReady: false, error: null }
  const listeners = new Set<() => void>()
  const set = (patch: Partial<EngineSnapshot>) => { snap = { ...snap, ...patch }; listeners.forEach((l) => l()) }
  const position = () => (source ? Math.max(0, (context.currentTime - startedAt) * 1000) : 0)
  const halt = () => { source?.stop(); source = null; clearInterval(timer) }
  const run = () => {
    if (!song || !track) return
    halt()
    source = new AudioBufferSourceNode(context, { buffer: track })
    source.connect(context.destination)
    startedAt = context.currentTime + 0.5
    source.start(startedAt)
    set({ phase: 'singing', leader: leaderAt(song, 0), duetReady: false })
    timer = setInterval(() => {
      const ms = position()
      if (ms >= song!.durationMs) { halt(); set({ phase: 'finished', leader: null, duetReady: true }) }
      else if (leaderAt(song!, ms) !== snap.leader) set({ leader: leaderAt(song!, ms) })
    }, 50)
  }
  const off = channel.onMessage((m) => {
    if ((m as { t?: string }).t === 'standin-start') run()
    if ((m as { t?: string }).t === 'standin-stop') { halt(); set({ phase: 'idle', leader: null }) }
  })
  return {
    outgoing: out.stream,
    setRemote(s) { remote?.disconnect(); remote = s && s.getAudioTracks().length ? context.createMediaStreamSource(s) : null; remote?.connect(context.destination) },
    setMic(s) { mic?.disconnect(); mic = s && context.createMediaStreamSource(s); mic?.connect(out) },
    load(s, t) { song = s; track = t },
    async start() { channel.send({ t: 'standin-start' }); run() },
    stop() { channel.send({ t: 'standin-stop' }); halt(); set({ phase: 'idle', leader: null }) },
    positionMs: position,
    getSnapshot: () => snap,
    subscribe(l) { listeners.add(l); return () => void listeners.delete(l) },
    setLevels() {},
    async renderDuet() { return track! },
    dispose() { off(); halt() },
  }
}
