import type {
  CreateDuetEngine,
  DuetEngine,
  EngineDiagnostics,
  EngineOptions,
  EngineSnapshot,
  Levels,
} from '../shared/engine.ts'
import type { Song } from '../shared/song.ts'
import { CONFIDENT, decimate, decimation, findSound, slice } from './align.ts'
import { canUseOpus, decodeTake, encodeTake } from './codec.ts'
import { createCapture } from './captureWorklet.ts'
import { mixDuet } from './duet.ts'
import { steadyPlayback } from './media.ts'
import { PeerClock } from './peerClock.ts'
import { buildPlan, leadIndexAt, planBridge, type Plan } from './plan.ts'
import { cutTake, Recording, TAKE_PAD, TAKE_RATE } from './recording.ts'
import { HeardSegment, Segment, SongClock } from './songClock.ts'
import { stretch } from './stretch.ts'
import { TakeReceiver, TakeSender, type ChunkAck } from './takeTransfer.ts'

type Message =
  | { type: 'ping'; sent: number }
  | { type: 'pong'; sent: number; at: number }
  | { type: 'hello'; song: string; voiceLatency: number; opus: boolean; reply: boolean }
  | { type: 'start'; run: number }
  | { type: 'refuse'; run: number; reason: string }
  | { type: 'lead'; run: number; index: number; song: number; at: number }
  | { type: 'lag'; run: number; delay: number }
  | { type: 'duet'; run: number; at: number }
  | { type: 'stop' }
  | ChunkAck

const LEAD_IN = 2
const LOOK_AHEAD = 0.6
const SWITCH_FADE = 0.06
const JOIN_FADE = 0.12
const MATCH_EVERY = 0.4
const MATCH_WINDOW = 1.5
const TRACK_IN_MIX = 0.7
/** Browser buffering between a sent mix and a heard one, used until it has been measured. */
const TYPICAL_BUFFERING = 0.25
const PARTNER_SILENT = 8

/** A lead this device is performing: the track in its ears, and the same track in the outgoing mix. */
interface LocalLead {
  source: AudioBufferSourceNode
  monitor: GainNode
  sent: GainNode
}

/** Everything that belongs to one performance of the song. */
interface Run {
  id: number
  /** Fixed for the whole song: the browser's own figure wanders, and following it would move the beat. */
  voiceLatency: number
  clock: SongClock
  recording: Recording
  /** Index into plan.leads that this device has acted on. */
  scheduled: number
  local: LocalLead | null
  /** The partner's mix we are listening to, or are about to. */
  heard: HeardSegment | null
  heardIndex: number
  /** When the partner's current lead started, in the partner's clock. */
  partnerLead: { index: number; song: number; at: number } | null
  heardSince: number
  lastMatch: number
  lastBelieved: number
  lastLag: number
  /** Trip from my playing something to the partner hearing it, as they measured it. */
  delayOut: number | null
  /** The same in the other direction, as measured here. */
  delayIn: number | null
  takes: Map<number, Float32Array<ArrayBuffer>>
  /** Takes already cut, with the delay each one ended on. */
  cut: Map<number, number>
  replayed: Set<number>
  sender: TakeSender
  receiver: TakeReceiver
  sources: Set<AudioBufferSourceNode>
  ended: boolean
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const now = () => performance.now() / 1000

export const createDuetEngine: CreateDuetEngine = ({ context, me, channel, getPeerConnection }: EngineOptions): DuetEngine => {
  const rate = context.sampleRate

  // ---- Wiring --------------------------------------------------------------------------------
  // Heard:  local track ─ monitor ─┐            Sent:  mic ─ micGate ──────────────┐
  //         partner's mix ─ gate ──┼─ speakers         local track ─ voiceDelay ───┼─ outgoing
  //         replayed harmony ──────┘
  // The voice reaches the mix late by the headphone and microphone delay, so the track waits for it.
  const outgoingNode = context.createMediaStreamDestination()
  outgoingNode.channelCount = 2
  const outgoingTrack = outgoingNode.stream.getAudioTracks()[0]
  if (outgoingTrack && 'contentHint' in outgoingTrack) outgoingTrack.contentHint = 'music'
  const gain = (value: number, to: AudioNode) => {
    const g = context.createGain()
    g.gain.value = value
    g.connect(to)
    return g
  }
  const trackLevel = gain(1, context.destination)
  const partnerLevel = gain(1, context.destination)
  const replayLevel = gain(1, context.destination)
  const partnerGate = gain(1, partnerLevel)
  const micGate = gain(1, outgoingNode)
  const trackSend = gain(TRACK_IN_MIX, outgoingNode)
  const voiceDelay = context.createDelay(2)
  voiceDelay.connect(trackSend)
  const micInput = context.createGain()
  micInput.connect(micGate)
  const remoteInput = context.createGain()
  remoteInput.connect(partnerGate)
  let micSource: MediaStreamAudioSourceNode | null = null
  let remoteSource: MediaStreamAudioSourceNode | null = null

  // ---- State ---------------------------------------------------------------------------------
  let song: Song | null = null
  let track: AudioBuffer | null = null
  let plan: Plan | null = null
  let songKey = ''
  let reference: Float32Array | null = null
  let partnerSong: string | null = null
  let partnerLatency = 0.03
  let opus = false
  let partnerOpus = false
  let chosenLatency: number | null = null
  let micLatency = 0.01
  let run: Run | null = null
  let proposed: { run: number; at: number } | null = null
  let duetSource: AudioBufferSourceNode | null = null
  let duetStartsAt = 0
  let rendered: Promise<AudioBuffer> | null = null
  let measuring: Recording | null = null
  let lastConfidence: number | null = null
  let handoverLog: EngineDiagnostics['handovers'] = []
  let disposed = false
  const partnerClock = new PeerClock()
  const contextLeads: number[] = []
  const remoteRecording = new Recording()
  const listeners = new Set<() => void>()

  const voiceLatency = () => chosenLatency ?? (context.outputLatency || context.baseLatency || 0.01) + micLatency
  let snapshot: EngineSnapshot = {
    phase: 'idle',
    leader: null,
    roundTripMs: null,
    duetReady: false,
    voiceLatencyMs: Math.round(voiceLatency() * 1000),
    error: null,
  }
  const update = (change: Partial<EngineSnapshot>) => {
    const keys = Object.keys(change) as (keyof EngineSnapshot)[]
    if (keys.every((k) => snapshot[k] === change[k])) return
    snapshot = { ...snapshot, ...change }
    listeners.forEach((l) => l())
  }

  const send = (m: Message) => channel.send(m)
  // currentTime moves in steps, so the largest recent difference is the freshest reading of it.
  const contextLead = () => (contextLeads.length ? Math.max(...contextLeads) : context.currentTime - now())
  const toWall = (at: number) => at - contextLead()
  const toContext = (wall: number) => wall + contextLead()

  const ramp = (p: AudioParam, value: number, at: number, seconds: number) => {
    const start = Math.max(at, context.currentTime)
    p.cancelAndHoldAtTime?.(start)
    if (!p.cancelAndHoldAtTime) p.cancelScheduledValues(start)
    p.setTargetAtTime(value, start, seconds / 4)
    p.setValueAtTime(value, start + seconds * 2)
  }
  /** Straight-line fade for a gain that has no other automation around `at`. */
  const fade = (p: AudioParam, from: number, to: number, at: number, seconds: number) => {
    p.setValueAtTime(from, at)
    p.linearRampToValueAtTime(to, at + seconds)
  }

  // ---- Capture -------------------------------------------------------------------------------
  let capture: AudioWorkletNode | null = null
  const ready = createCapture(context, (block) => {
    contextLeads.push(context.currentTime - now())
    if (contextLeads.length > 60) contextLeads.shift()
    remoteRecording.add(block.frame, block.remote)
    remoteRecording.dropBefore(block.frame - rate * 8)
    run?.recording.add(block.frame, block.mic)
    measuring?.add(block.frame, block.mic)
    tick()
  }).then((node) => {
    if (disposed) return node.disconnect()
    capture = node
    micInput.connect(node, 0, 0)
    remoteInput.connect(node, 0, 1)
  })
  ready.catch(() => update({ error: 'This browser could not start the audio engine.' }))

  // ---- Leading and listening -----------------------------------------------------------------
  const play = (r: Run, buffer: AudioBuffer, to: AudioNode[], at: number, offset: number, length?: number) => {
    const source = context.createBufferSource()
    source.buffer = buffer
    to.forEach((n) => source.connect(n))
    const late = Math.max(0, context.currentTime + 0.005 - at)
    source.start(at + late, Math.max(0, offset + late), length === undefined ? undefined : Math.max(0, length - late))
    r.sources.add(source)
    source.onended = () => {
      r.sources.delete(source)
      source.disconnect()
    }
    return source
  }

  /** From `at`, this device plays the track from `position` and its mix is what both people follow. */
  const beginLead = (r: Run, index: number, at: number, position: number) => {
    const monitor = gain(0, trackLevel)
    const sent = gain(1, voiceDelay)
    const early = Math.min(SWITCH_FADE / 2, position)
    const source = play(r, track!, [monitor, sent], at - early, position - early)
    fade(monitor.gain, 0, 1, Math.max(context.currentTime, at - early), SWITCH_FADE)
    fade(partnerGate.gain, 1, 0, Math.max(context.currentTime, at - early), SWITCH_FADE)
    ramp(micGate.gain, 1, at, 0.02)
    r.clock.push(new Segment(at, [{ at, offset: position - at }]))
    r.local = { source, monitor, sent }
    r.scheduled = index
    send({ type: 'lead', run: r.id, index, song: position, at: toWall(at) })
  }

  const expectedDelayIn = (r: Run) =>
    r.delayIn ??
    (r.delayOut !== null
      ? r.delayOut - r.voiceLatency + partnerLatency
      : (partnerClock.roundTrip ?? 0.2) / 2 + TYPICAL_BUFFERING + partnerLatency)

  const expectedDelayOut = (r: Run) =>
    r.delayOut ?? (partnerClock.roundTrip ?? 0.2) / 2 + TYPICAL_BUFFERING + r.voiceLatency

  /** Hands the song to the partner at the end of this device's lead, and fills the wait. */
  const endLead = (r: Run, index: number) => {
    const handover = plan!.handovers[index]
    const at = r.clock.contextAt(handover.release)!
    const loop = expectedDelayOut(r) + expectedDelayIn(r)
    const bridge = planBridge(handover, loop)
    const arrives = at + bridge.wait
    const { monitor, sent, source } = r.local!
    fade(monitor.gain, 1, 0, Math.max(context.currentTime, at), 0.02)
    // The partner needs a little more of this mix to blend into their own copy.
    const sentUntil = at + r.voiceLatency + 0.4
    fade(sent.gain, 1, 0, at + 0.4, 0.05)
    source.stop(sentUntil + 0.2)
    ramp(micGate.gain, 0, at + r.voiceLatency + 0.05, 0.05)
    r.local = null

    const heardFor = bridge.played + (bridge.played === bridge.wait ? JOIN_FADE : 0)
    if (bridge.music > 0.1) {
      const ratio = bridge.played / bridge.music
      const from = Math.round(handover.release * rate)
      const length = Math.ceil((heardFor / ratio + 0.2) * rate)
      const parts = Array.from({ length: track!.numberOfChannels }, (_, c) => slice(track!.getChannelData(c), from, length))
      const slowed = stretch(parts, ratio, Math.ceil(heardFor * rate))
      const buffer = context.createBuffer(slowed.length, slowed[0].length, rate)
      slowed.forEach((c, i) => buffer.copyToChannel(c, i))
      const level = gain(0, trackLevel)
      play(r, buffer, [level], at, 0)
      fade(level.gain, 0, 1, Math.max(context.currentTime, at), 0.02)
      fade(level.gain, 1, 0, at + heardFor - JOIN_FADE, JOIN_FADE)
    }
    fade(partnerGate.gain, 0, 1, arrives, JOIN_FADE)
    r.clock.push(new Segment(at, [
      { at, offset: handover.release - at },
      { at: arrives, offset: handover.join - arrives },
    ]))
    const heard = new HeardSegment(arrives, { at: arrives, offset: handover.join - arrives })
    r.clock.push(heard)
    listenTo(r, index + 1, heard, at + loop)
    handoverLog.push({ index, role: 'outgoing', predictedLoopMs: loop * 1000 })
    r.scheduled = index + 1
  }

  const listenTo = (r: Run, index: number, heard: HeardSegment, since: number) => {
    r.heard = heard
    r.heardIndex = index
    r.heardSince = since
    r.lastMatch = 0
  }

  /** Works out which moment of the track the partner's mix is at, by finding the mix inside the track. */
  const followPartner = (r: Run) => {
    const { heard } = r
    const factor = decimation(rate)
    const end = remoteRecording.end
    const start = end - Math.round((MATCH_WINDOW * rate) / factor) * factor
    if (!heard || !reference || start / rate < r.heardSince || end / rate - r.lastMatch < MATCH_EVERY) return
    r.lastMatch = end / rate
    const needle = decimate(remoteRecording.read(start, end - start), factor)
    const slow = rate / factor
    // After a long silence or a reconnection the delay may have moved a lot, so look further.
    const sure = heard.locked && r.lastMatch - r.lastBelieved < 4
    const reach = Math.round((sure ? 0.4 : 1.2) * slow)
    const expected = heard.songAt(start / rate) * slow
    const from = Math.round(expected) - reach
    const match = findSound(needle, slice(reference, from, needle.length + reach * 2), reach)
    lastConfidence = match?.confidence ?? null
    if (!match || match.confidence < CONFIDENT) return
    const wasLocked = heard.locked
    const offset = (from + match.position) / slow - start / rate
    if (!heard.measure((start + end) / 2 / rate, offset)) return
    r.lastBelieved = r.lastMatch

    const lead = r.partnerLead
    const startedAt = lead && lead.index === r.heardIndex ? partnerClock.toMine(lead.at) : null
    if (lead && startedAt !== null) {
      // Same song position: when the partner played it, against when it was heard here.
      r.delayIn = heard.contextAt(lead.song) - toContext(startedAt)
      if (context.currentTime - r.lastLag > 1) {
        r.lastLag = context.currentTime
        send({ type: 'lag', run: r.id, delay: r.delayIn })
      }
    }
    if (!wasLocked && r.heardIndex > 0) {
      const mine = r.clock.segments[r.clock.segments.indexOf(heard) - 1]
      const release = plan!.leads[r.heardIndex].from
      const entry = handoverLog.findLast((h) => h.index === r.heardIndex - 1)
      if (mine && entry) entry.actualLoopMs = (heard.contextAt(release) - mine.contextAt(release)) * 1000
    }
  }

  const playReplays = (r: Run, position: number) => {
    plan!.replays.forEach((replay, i) => {
      const audio = r.takes.get(replay.take)
      if (replay.leader !== me || r.replayed.has(i) || !audio || !r.local) return
      const begins = Math.max(0, replay.from - TAKE_PAD / 2)
      if (position < begins - LOOK_AHEAD || position > replay.to - 0.3) return
      r.replayed.add(i)
      const buffer = context.createBuffer(1, audio.length, TAKE_RATE)
      buffer.copyToChannel(audio, 0)
      const level = gain(0, replayLevel)
      // If the recording only just arrived, it joins in partway, still on the beat.
      const at = Math.max(r.clock.contextAt(begins)!, context.currentTime + 0.03)
      const into = r.clock.songAt(at)! - (replay.from - TAKE_PAD)
      play(r, buffer, [level], at, into)
      // Neighbouring takes overlap here, and fade across each other.
      fade(level.gain, 0, 1, at, TAKE_PAD)
      fade(level.gain, 1, 0, r.clock.contextAt(replay.to)! - TAKE_PAD / 2, TAKE_PAD)
    })
  }

  const cutFinishedTakes = (r: Run, position: number) => {
    plan!.takes.forEach((take, i) => {
      // Waits for the late end of the voice, and for the next timing readings to settle.
      if (take.singer !== me || r.cut.has(i) || position < take.to + r.voiceLatency + 1.5) return
      const before = plan!.takes.findIndex((t) => t.singer === me && Math.abs(t.to - take.from) < 1e-6)
      const { audio, delay } = cutTake(
        r.recording, rate, r.clock, r.voiceLatency, take.from - TAKE_PAD, take.to + TAKE_PAD, r.cut.get(before),
      )
      r.cut.set(i, delay)
      r.takes.set(i, audio)
      const urgent = plan!.replays.some((x) => x.take === i)
      void encodeTake(audio, opus && partnerOpus).then((encoded) => {
        r.sender.add(r.id, i, encoded, urgent)
        r.sender.pump(context.currentTime)
      })
    })
  }

  const finish = (r: Run) => {
    if (r.ended) return
    r.ended = true
    const at = context.currentTime
    ramp(micGate.gain, 1, at + r.voiceLatency + 0.2, 0.05)
    ramp(partnerGate.gain, 1, at, 0.05)
    r.heard = null
    steadyPlayback(getPeerConnection(), false)
    update({ phase: 'finished', leader: null })
  }

  const tick = () => {
    const r = run
    if (!r || !plan || !track) return
    r.sender.pump(context.currentTime)
    followPartner(r)
    const at = context.currentTime
    const position = r.clock.songAt(at)
    if (position === null) return
    cutFinishedTakes(r, position)
    if (plan.takes.length === r.takes.size && r.ended) update({ duetReady: true })
    if (r.ended) return
    if (position >= track.duration) return finish(r)

    const next = plan.handovers[r.scheduled]
    if (next && position > next.release - LOOK_AHEAD) {
      if (next.from === me) endLead(r, r.scheduled)
      else {
        // Taking over: carry on from the exact moment being heard, so the switch is inaudible.
        const start = Math.max(r.clock.contextAt(next.release)!, at + 0.05)
        handoverLog.push({ index: r.scheduled, role: 'incoming' })
        r.heard = null
        beginLead(r, r.scheduled + 1, start, r.clock.songAt(start)!)
      }
    }
    playReplays(r, position)

    if (r.heardIndex > 0 && r.heard && r.partnerLead?.index !== r.heardIndex && at > r.heardSince + PARTNER_SILENT) {
      halt()
      update({ error: 'Lost touch with your partner during the handover.' })
      return
    }
    const handing = plan.handovers.some((h) => position >= h.release && position < h.start)
    update({
      phase: position < 0 ? 'starting' : handing ? 'handover' : 'singing',
      leader: plan.leads[leadIndexAt(plan, position)].leader,
    })
  }

  // ---- Starting and stopping -------------------------------------------------------------------
  const halt = () => {
    const r = run
    run = null
    r?.sources.forEach((s) => s.stop())
    duetSource?.stop()
    duetSource = null
    rendered = null
    steadyPlayback(getPeerConnection(), false)
    for (const g of [micGate.gain, partnerGate.gain]) {
      g.cancelScheduledValues(0)
      g.setTargetAtTime(1, context.currentTime, 0.02)
    }
    update({ phase: 'idle', leader: null, duetReady: false })
  }

  /** Stopping the finished duet keeps the recordings, so it can be played or saved again. */
  const stopHere = () => {
    if (!duetSource) return halt()
    const source = duetSource
    duetSource = null
    source.stop()
    update({ phase: 'finished' })
  }

  const begin = (id: number) => {
    halt()
    handoverLog = []
    lastConfidence = null
    const latency = voiceLatency()
    voiceDelay.delayTime.value = latency
    announce(false)
    steadyPlayback(getPeerConnection(), true)
    const r: Run = {
      id,
      voiceLatency: latency,
      clock: new SongClock(),
      recording: new Recording(),
      scheduled: 0,
      local: null,
      heard: null,
      heardIndex: -1,
      partnerLead: null,
      heardSince: 0,
      lastMatch: 0,
      lastBelieved: 0,
      lastLag: 0,
      delayOut: null,
      delayIn: null,
      takes: new Map(),
      cut: new Map(),
      replayed: new Set(),
      sender: new TakeSender((data) => channel.send(data)),
      receiver: new TakeReceiver(),
      sources: new Set(),
      ended: false,
    }
    run = r
    update({ phase: 'starting', leader: plan!.leads[0].leader, error: null })
    if (plan!.leads[0].leader === me) beginLead(r, 0, context.currentTime + LEAD_IN, 0)
  }

  const refusal = (): string | null => {
    if (!plan || !track) return 'Pick a song first.'
    if (partnerSong !== songKey) return 'Your partner is still loading the song.'
    return null
  }

  const announce = (reply: boolean) =>
    send({ type: 'hello', song: songKey, voiceLatency: voiceLatency(), opus, reply })

  const setLatency = (seconds: number | null) => {
    chosenLatency = seconds === null ? null : Math.min(2, Math.max(0, seconds))
    // Changing it mid-song would shift the beat for the listener, so the next start picks it up.
    if (!run) voiceDelay.delayTime.value = voiceLatency()
    update({ voiceLatencyMs: Math.round(voiceLatency() * 1000) })
    announce(false)
  }

  const startDuet = async (wall: number) => {
    const r = run
    const buffer = await engine.renderDuet()
    if (run !== r || !r) return
    duetSource?.stop()
    const at = toContext(wall)
    const source = play(r, buffer, [trackLevel], at, 0)
    duetSource = source
    duetStartsAt = at
    const forget = source.onended
    source.onended = (e) => {
      forget?.call(source, e)
      if (duetSource !== source) return
      duetSource = null
      update({ phase: 'finished' })
    }
    update({ phase: 'duet' })
  }

  // ---- Messages --------------------------------------------------------------------------------
  const receive = (m: Message) => {
    switch (m.type) {
      case 'ping':
        return send({ type: 'pong', sent: m.sent, at: now() })
      case 'pong':
        partnerClock.add(m.sent, m.at, now())
        return update({ roundTripMs: Math.round(partnerClock.roundTrip! * 1000) })
      case 'hello':
        partnerSong = m.song
        partnerLatency = m.voiceLatency
        partnerOpus = m.opus
        if (m.reply) announce(false)
        return
      case 'start': {
        if (refusal() || !capture) return send({ type: 'refuse', run: m.run, reason: 'Your partner is still loading the song.' })
        // Both pressed start at once: the lower number wins on both sides.
        if (proposed && proposed.run === run?.id && proposed.run < m.run && now() - proposed.at < 2) return
        void context.resume()
        return begin(m.run)
      }
      case 'refuse':
        if (run?.id !== m.run) return
        halt()
        return update({ error: m.reason })
      case 'stop':
        return stopHere()
    }
    const r = run
    if (!r || m.run !== r.id) return
    switch (m.type) {
      case 'ack':
        return r.sender.acknowledged(m, context.currentTime)
      case 'lag':
        r.delayOut = m.delay
        return
      case 'duet':
        return void startDuet(partnerClock.toMine(m.at) ?? now() + 1)
      case 'lead': {
        r.partnerLead = m
        if (m.index > 0) return
        const arrives = toContext(partnerClock.toMine(m.at) ?? now() + LEAD_IN) + expectedDelayIn(r)
        const heard = new HeardSegment(context.currentTime, { at: arrives, offset: m.song - arrives })
        r.clock.push(heard)
        listenTo(r, 0, heard, arrives)
        ramp(micGate.gain, 0, context.currentTime, 0.05)
        return
      }
    }
  }

  const unsubscribe = channel.onMessage((data) => {
    if (data instanceof ArrayBuffer) {
      const got = run?.receiver.receive(data, run.id)
      if (!run || !got) return
      send(got.ack)
      const r = run
      const { done } = got
      if (done) {
        decodeTake(done).then(
          (audio) => r.takes.set(done.take, audio),
          () => update({ error: 'A recording from your partner could not be read.' }),
        )
      }
    } else if (data && typeof data === 'object' && 'type' in data) receive(data as Message)
  })
  let pings = 0
  const pinger = setInterval(() => {
    // Eager at first so the clocks agree before the first song, then only enough to keep up.
    if (pings++ < 15 || pings % 5 === 0) send({ type: 'ping', sent: now() })
  }, 300)

  const engine: DuetEngine = {
    outgoing: outgoingNode.stream,
    setRemote(stream) {
      remoteSource?.disconnect()
      remoteSource = stream?.getAudioTracks().length ? context.createMediaStreamSource(stream) : null
      remoteSource?.connect(remoteInput)
      if (stream) {
        steadyPlayback(getPeerConnection(), run !== null && !run.ended)
        announce(true)
      }
    },
    setMic(stream) {
      micSource?.disconnect()
      const mic = stream?.getAudioTracks()[0]
      micSource = stream && mic ? context.createMediaStreamSource(stream) : null
      micSource?.connect(micInput)
      const reported = (mic?.getSettings() as { latency?: number } | undefined)?.latency
      micLatency = reported || 0.01
      setLatency(chosenLatency)
    },
    load(nextSong, nextTrack) {
      if (nextTrack.sampleRate !== rate) throw new Error('Decode the track with the same AudioContext the engine uses.')
      if (run) halt()
      if (track !== nextTrack) {
        const mono = new Float32Array(nextTrack.length)
        for (let c = 0; c < nextTrack.numberOfChannels; c++) {
          const x = nextTrack.getChannelData(c)
          for (let i = 0; i < mono.length; i++) mono[i] += x[i] / nextTrack.numberOfChannels
        }
        reference = decimate(mono, decimation(rate))
      }
      song = nextSong
      track = nextTrack
      plan = buildPlan({ ...nextSong, durationMs: nextTrack.duration * 1000 })
      songKey = JSON.stringify([song.id, song.sections, song.lines.map((l) => [l.startMs, l.endMs])])
      update({ error: null })
      announce(true)
    },
    async start() {
      const reason = refusal()
      if (reason) {
        update({ error: reason })
        throw new Error(reason)
      }
      await context.resume()
      await ready
      const id = Math.floor(Math.random() * 0xffffffff)
      // The partner has to know the run before anything about it arrives.
      proposed = { run: id, at: now() }
      send({ type: 'start', run: id })
      begin(id)
    },
    stop() {
      send({ type: 'stop' })
      stopHere()
    },
    positionMs() {
      if (duetSource) return Math.max(0, context.currentTime - duetStartsAt) * 1000
      if (run?.ended) return (track?.duration ?? 0) * 1000
      return (run?.clock.songAt(context.currentTime) ?? (run ? -LEAD_IN : 0)) * 1000
    },
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    setLevels(levels: Partial<Levels>) {
      const set = (g: GainNode, v?: number) => v !== undefined && g.gain.setTargetAtTime(v, context.currentTime, 0.02)
      set(trackLevel, levels.track)
      set(partnerLevel, levels.partner)
      set(replayLevel, levels.replayedHarmony)
    },
    async renderDuet() {
      if (!snapshot.duetReady || !run || !plan || !track) throw new Error('The duet is not ready yet.')
      const { takes } = run
      const { takes: specs } = plan
      const source = track
      rendered ??= Promise.resolve().then(() => {
        const channels = Array.from({ length: Math.min(2, source.numberOfChannels) }, (_, c) => source.getChannelData(c))
        const mixed = mixDuet(channels, rate, specs, takes)
        const buffer = context.createBuffer(2, source.length, rate)
        mixed.forEach((c, i) => buffer.copyToChannel(c, i))
        return buffer
      })
      return rendered
    },
    async playDuet() {
      if (!snapshot.duetReady || !run) throw new Error('The duet is not ready yet.')
      const at = now() + 1.5
      send({ type: 'duet', run: run.id, at })
      await startDuet(at)
    },
    setVoiceLatency: (ms) => setLatency(ms === null ? null : ms / 1000),
    async measureVoiceLatency() {
      await context.resume()
      await ready
      if (run) return null
      const length = Math.round(rate * 1.6)
      const buffer = context.createBuffer(1, length, rate)
      const x = buffer.getChannelData(0)
      // Three rising chirps, unevenly spaced so one cannot be mistaken for another.
      for (const [start, top] of [[0, 3000], [0.45, 2400], [1.05, 3400]]) {
        for (let i = 0; i < rate * 0.15; i++) {
          const t = i / rate
          x[Math.round(start * rate) + i] = 0.5 * Math.sin(2 * Math.PI * (400 * t + ((top - 400) * t * t) / 0.3)) * Math.sin((Math.PI * t) / 0.15)
        }
      }
      const recording = (measuring = new Recording())
      const startFrame = Math.round((context.currentTime + 0.2) * rate)
      const source = context.createBufferSource()
      source.buffer = buffer
      source.connect(context.destination)
      source.start(startFrame / rate)
      await wait(2900)
      if (measuring === recording) measuring = null
      const factor = decimation(rate)
      const heard = decimate(recording.read(startFrame, length + Math.round(rate * 0.9)), factor)
      const match = findSound(decimate(x, factor), heard)
      if (run || !match || match.confidence < 12) return null
      const seconds = (match.position * factor) / rate
      setLatency(seconds)
      return Math.round(seconds * 1000)
    },
    diagnostics() {
      return {
        voiceLatencyMs: voiceLatency() * 1000,
        heardDelayMs: run?.delayIn == null ? null : run.delayIn * 1000,
        locked: run?.heard?.locked ?? false,
        confidence: lastConfidence,
        handovers: handoverLog,
        takes: (plan?.takes ?? []).map((t, index) => ({
          index,
          singer: t.singer,
          sectionId: t.sectionId,
          fromMs: t.from * 1000,
          toMs: t.to * 1000,
          ready: run?.takes.has(index) ?? false,
        })),
        replaysPlayed: [...(run?.replayed ?? [])].map((i) => {
          const { from } = plan!.replays[i]
          return song!.sections.findLast((s) => s.startMs / 1000 <= from + 1)?.id ?? String(i)
        }),
      }
    },
    dispose() {
      disposed = true
      clearInterval(pinger)
      unsubscribe()
      halt()
      listeners.clear()
      capture?.disconnect()
      micSource?.disconnect()
      remoteSource?.disconnect()
      for (const n of [trackLevel, partnerLevel, replayLevel, partnerGate, micGate, trackSend, voiceDelay]) n.disconnect()
    },
  }
  announce(true)
  void canUseOpus().then((yes) => {
    opus = yes
    announce(false)
  })
  return engine
}
