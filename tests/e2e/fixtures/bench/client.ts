import { createDuetEngine, MIC_CONSTRAINTS, tuneOpusSdp } from '../../../../src/sync/index.ts'
import type { Song } from '../../../../src/shared/song.ts'

const song: Song = {
  id: 'sync-test', title: 'Sync test', audioUrl: '/songs/sync-test.wav', durationMs: 46000, lines: [],
  sections: [
    { id: 'solo-a', name: 'Solo A', startMs: 4000, endMs: 12000, part: 'A' },
    { id: 'together-1', name: 'Together', startMs: 12000, endMs: 20000, part: 'together', leader: 'A' },
    { id: 'solo-b', name: 'Solo B', startMs: 22000, endMs: 30000, part: 'B' },
    { id: 'together-2', name: 'Together again', startMs: 30000, endMs: 38000, part: 'together', leader: 'B', repeatOf: 'together-1' },
    { id: 'outro', name: 'Outro', startMs: 40000, endMs: 44000, part: 'together', leader: 'B' },
  ],
}

const add = (tag: string, id: string) => {
  const e = document.createElement(tag)
  e.dataset.testid = id
  e.textContent = id
  document.body.append(e)
  return e
}
const joining = location.pathname.startsWith('/r/')
const me = joining ? 'B' : 'A'
add('input', 'name-input')
add('button', joining ? 'join-room' : 'create-room').onclick = async () => {
  if (!joining) history.pushState(null, '', '/r/' + Math.random().toString(36).slice(2))
  const status = add('p', 'partner-status')
  const start = add('button', 'start-song')
  const duet = add('button', 'play-duet') as HTMLButtonElement
  duet.disabled = true

  const context = new AudioContext()
  const pc = new RTCPeerConnection()
  const data = pc.createDataChannel('engine', { negotiated: true, id: 1 })
  data.binaryType = 'arraybuffer'
  const queue: (string | ArrayBuffer)[] = []
  const flush = () => { while (data.readyState === 'open' && queue.length) data.send(queue.shift() as string) }
  data.onopen = flush
  const engine = createDuetEngine({
    context, me, getPeerConnection: () => pc,
    channel: {
      send(m) { queue.push(m instanceof ArrayBuffer ? m : JSON.stringify(m)); flush() },
      onMessage(listener) {
        const hear = (e: MessageEvent) => listener(typeof e.data === 'string' ? JSON.parse(e.data) : e.data)
        data.addEventListener('message', hear)
        return () => data.removeEventListener('message', hear)
      },
    },
  })
  Object.assign(window, { __engine: engine })
  engine.setMic(await navigator.mediaDevices.getUserMedia({ audio: MIC_CONSTRAINTS }))
  engine.load(song, await context.decodeAudioData(await (await fetch(song.audioUrl)).arrayBuffer()))
  pc.addTrack(engine.outgoing.getAudioTracks()[0], engine.outgoing)
  pc.ontrack = (e) => {
    // Chrome only decodes a remote stream that some element is playing.
    const quiet = new Audio()
    quiet.muted = true
    quiet.srcObject = e.streams[0]
    void quiet.play()
    engine.setRemote(e.streams[0])
  }
  pc.onconnectionstatechange = () => { status.dataset.state = pc.connectionState }

  const ws = new WebSocket(`ws://${location.host}${location.pathname}`)
  const tell = (m: object) => ws.send(JSON.stringify(m))
  const describe = async () => {
    const d = await (pc.remoteDescription ? pc.createAnswer() : pc.createOffer())
    await pc.setLocalDescription({ type: d.type, sdp: tuneOpusSdp(d.sdp!) })
    tell({ sdp: pc.localDescription })
  }
  pc.onicecandidate = (e) => { if (e.candidate) tell({ candidate: e.candidate }) }
  const early: RTCIceCandidateInit[] = []
  let chain = Promise.resolve()
  ws.onmessage = (e) => {
    chain = chain.then(async () => {
      const m = JSON.parse(e.data as string)
      if (m.joined) await describe()
      else if (m.candidate) await (pc.remoteDescription ? pc.addIceCandidate(m.candidate) : early.push(m.candidate))
      else if (m.sdp) {
        await pc.setRemoteDescription(m.sdp)
        for (const c of early.splice(0)) await pc.addIceCandidate(c)
        if (m.sdp.type === 'offer') await describe()
      }
    })
  }
  ws.onopen = () => { if (joining) tell({ joined: true }) }
  start.onclick = () => void engine.start()
  duet.onclick = () => void engine.playDuet()
  engine.subscribe(() => {
    duet.disabled = !engine.getSnapshot().duetReady
    const { error } = engine.getSnapshot()
    if (error) console.error(error)
  })
}
