import { useEffect, useRef, useState } from 'react'
import { other, resolveLeaders, sectionIndexAt, type Singer, type Song } from '../shared/song.ts'
import { clock } from './lyrics.ts'
import { useFrame } from './player.ts'
import type { RoomProps } from './Room.tsx'
import { Timeline } from './Timeline.tsx'

/** How long before a part begins to announce it. */
const HEADS_UP_MS = 6000

export function Stage({ session, state, names }: RoomProps) {
  const song = state.room!.song!
  const [tick, setTick] = useState(0)
  const playhead = useRef<HTMLDivElement>(null)
  const position = useRef<HTMLSpanElement>(null)

  useFrame(() => {
    const ms = session.positionMs()
    if (playhead.current) playhead.current.style.left = `${Math.max(0, Math.min(100, (ms / song.durationMs) * 100))}%`
    if (position.current) position.current.dataset.ms = ms.toFixed(1)
    const next = Math.floor(ms / 50) * 50
    if (next !== tick) setTick(next)
  })

  return (
    <div className="stage">
      <Cue {...{ song, ms: tick, me: state.me, names }} leaderNow={state.engine.leader} phase={state.engine.phase} />
      <Lyrics song={song} ms={tick} />
      <footer className="stage-bar">
        <Timeline song={song} playhead={playhead} />
        <div className="row">
          <span className="time" ref={position} data-testid="song-position">{clock(Math.max(0, tick))}</span>
          <Volumes session={session} partnerName={names[other(state.me)]} />
          <button onClick={() => session.stop()} data-testid="stop-song">Stop</button>
        </div>
      </footer>
    </div>
  )
}

export function cueFor(song: Song, ms: number, me: Singer, names: Record<Singer, string>) {
  const them = names[other(me)]
  const leaders = resolveLeaders(song)
  const i = sectionIndexAt(song, ms)
  const nextIndex = song.sections.findIndex((s) => s.startMs > ms)
  const next = song.sections[nextIndex]
  const say = (index: number): { title: string; detail: string } => {
    const s = song.sections[index]
    if (s.part === me) return { title: 'Your part', detail: `${them} is listening` }
    if (s.part !== 'together') return { title: `${them}’s part`, detail: 'Listen along' }
    return leaders[index] === me
      ? { title: 'Together, you lead', detail: `${them} is harmonizing with you` }
      : { title: 'Together, you harmonize', detail: `Follow ${them}’s voice` }
  }
  const wait = next ? next.startMs - ms : Infinity
  const upNext = next && wait < HEADS_UP_MS && (i < 0 || next.part !== song.sections[i].part || leaders[nextIndex] !== leaders[i])
    ? { title: say(nextIndex).title, seconds: Math.ceil(wait / 1000) }
    : null
  const part = i >= 0 ? song.sections[i].part : null
  if (i >= 0) return { ...say(i), part, section: song.sections[i], upNext }
  if (next) return { title: 'Music', detail: '', part, section: null, upNext }
  return { title: 'That’s the song', detail: '', part, section: null, upNext: null }
}

function Cue(props: { song: Song; ms: number; me: Singer; names: Record<Singer, string>; leaderNow: Singer | null; phase: string }) {
  const cue = cueFor(props.song, props.ms, props.me, props.names)
  const starting = props.phase === 'starting' || props.ms < 0
  return (
    <div className="cue" data-part={cue.part ?? 'none'} data-testid="current-leader" data-leader={props.leaderNow ?? ''}>
      <p className="cue-section" data-testid="current-section" data-section-id={cue.section?.id ?? ''}>{cue.section?.name ?? '\u00a0'}</p>
      <h1>{starting ? 'Get ready' : cue.title}</h1>
      <p className="cue-detail">
        {starting ? 'The song is about to start' : cue.upNext ? <strong>Next: {cue.upNext.title.toLowerCase().startsWith('your') || cue.upNext.title.startsWith('Together') ? lower(cue.upNext.title) : cue.upNext.title}, in {cue.upNext.seconds}</strong> : cue.detail || '\u00a0'}
      </p>
    </div>
  )
}
const lower = (s: string) => s[0].toLowerCase() + s.slice(1)

export function Lyrics({ song, ms }: { song: Song; ms: number }) {
  // The next line takes the spotlight a moment early, so there's time to breathe in.
  const started = song.lines.findLastIndex((l) => l.startMs <= ms + 250)
  const line = song.lines[started]
  const resting = !line || ms > line.endMs + 300
  const list = useRef<HTMLOListElement>(null)
  const focus = resting ? Math.min(started + 1, song.lines.length - 1) : started

  useEffect(() => {
    const box = list.current
    const el = box?.children[focus] as HTMLElement | undefined
    if (!box || !el) return
    const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
    box.scrollTo({ top: el.offsetTop - box.clientHeight * 0.38 + el.offsetHeight / 2, behavior: calm ? 'auto' : 'smooth' })
  }, [focus])

  return (
    <ol className="stage-lyrics" ref={list}>
      {song.lines.map((l, i) => {
        const part = song.sections.find((s) => l.startMs >= s.startMs && l.startMs < s.endMs)?.part ?? 'together'
        const now = i === started && !resting
        return <li key={i} data-part={part} data-state={now ? 'now' : i < focus ? 'past' : i === focus ? 'next' : 'later'} aria-current={now || undefined}>{l.text}</li>
      })}
    </ol>
  )
}

function Volumes({ session, partnerName }: { session: RoomProps['session']; partnerName: string }) {
  return (
    <details className="volumes">
      <summary>Volume</summary>
      <div>
        <label>Music<input type="range" min={0} max={1} step={0.01} defaultValue={1} onChange={(e) => session.setLevels({ track: Number(e.target.value) })} /></label>
        <label>{partnerName}<input type="range" min={0} max={1} step={0.01} defaultValue={1} onChange={(e) => session.setLevels({ partner: Number(e.target.value) })} /></label>
        <label>Earlier harmonies<input type="range" min={0} max={1} step={0.01} defaultValue={1} onChange={(e) => session.setLevels({ replayedHarmony: Number(e.target.value) })} /></label>
      </div>
    </details>
  )
}
