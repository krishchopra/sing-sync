import { useEffect, useRef, useState } from 'react'
import type { Song } from '../shared/song.ts'
import { clock, shiftSong, type Draft } from './lyrics.ts'
import { useFrame, useLocalPlayer } from './player.ts'

interface TapProps {
  context: AudioContext
  buffer: AudioBuffer
  draft: Draft
  onBack: () => void
  onDone: (draft: Draft) => void
}

/** Plays the song while the user taps as each line begins. */
export function TapTiming({ context, buffer, draft, onBack, onDone }: TapProps) {
  const player = useLocalPlayer(context, buffer)
  const lines = draft.sections.flatMap((s) => s.lines)
  const [times, setTimes] = useState<number[]>([])
  const list = useRef<HTMLOListElement>(null)
  const next = times.length

  useEffect(() => {
    // Newer browsers return a promise here, which React must not mistake for a cleanup function.
    void list.current?.children[next]?.scrollIntoView({ block: 'center', behavior: 'smooth' })
  }, [next])

  function tap() {
    if (!player.playing) return player.play()
    const now = player.positionMs()
    if (now <= (times.at(-1) ?? -1) + 100) return
    const all = [...times, Math.round(now)]
    setTimes(all)
    if (all.length < lines.length) return
    player.pause()
    let i = 0
    onDone({ ...draft, sections: draft.sections.map((s) => ({ ...s, lines: s.lines.map((l) => ({ ...l, startMs: all[i++] })) })) })
  }

  function redo() {
    const kept = times.slice(0, -1)
    setTimes(kept)
    player.play((times.at(-1) ?? 0) - 3000)
  }

  return (
    <div className="step">
      <p>Play the song and tap as each line begins. You only do this once per song.</p>
      <ol className="tap-lines" ref={list}>
        {lines.map((l, i) => <li key={i} data-state={i < next ? 'done' : i === next ? 'next' : 'later'}>{l.text}</li>)}
      </ol>
      <button className="primary big" autoFocus onClick={tap}>{!player.playing ? (next ? 'Carry on' : 'Play the song') : 'Tap as this line begins'}</button>
      <div className="row">
        <button onClick={redo} disabled={!next}>Redo last line</button>
        <button className="link" onClick={onBack}>Different lyrics</button>
      </div>
    </div>
  )
}

interface CheckProps {
  context: AudioContext
  buffer: AudioBuffer
  song: Song
  busy: string | null
  saveLabel: string
  onBack?: () => void
  onSave: (song: Song) => void
}

/** Karaoke versions often start earlier or later than the original recording, so let people slide the words. */
export function CheckTiming({ context, buffer, song, busy, saveLabel, onBack, onSave }: CheckProps) {
  const player = useLocalPlayer(context, buffer)
  const [offset, setOffset] = useState(0)
  const [ms, setMs] = useState(0)
  useFrame(() => {
    const now = Math.floor(player.positionMs() / 50) * 50
    if (now !== ms) setMs(now)
  })
  const at = ms - offset
  const nowIndex = song.lines.findLastIndex((l) => l.startMs <= at)
  const current = song.lines[nowIndex]
  const first = song.lines[0]
  const nudge = (by: number) => setOffset((o) => o + by)
  const seconds = `${offset < 0 ? 'earlier' : 'later'} by ${Math.abs(offset / 1000).toFixed(1)} s`

  return (
    <div className="step">
      <p>Play a little and check that the words arrive with the music. If they’re off, slide them, or tap when the first line should start.</p>
      <div className="check-lyrics" aria-live="off">
        <p>{current && at < current.endMs + 400 ? current.text : '\u00a0'}</p>
        <p>{song.lines[nowIndex + 1]?.text ?? '\u00a0'}</p>
      </div>
      <div className="row scrub">
        <button onClick={() => (player.playing ? player.pause() : player.play())}>{player.playing ? 'Pause' : 'Play'}</button>
        <input type="range" aria-label="Position in the song" min={0} max={buffer.duration * 1000} value={ms}
          onChange={(e) => { const to = Number(e.target.value); player.play(to) }} />
        <span className="time">{clock(ms)}</span>
      </div>
      <div className="row">
        <span className="nudge" role="group" aria-label="Slide the words">
          <button onClick={() => nudge(-500)}>−0.5 s</button>
          <button onClick={() => nudge(-100)}>−0.1 s</button>
          <output>{offset ? `Words ${seconds}` : 'Original timing'}</output>
          <button onClick={() => nudge(100)}>+0.1 s</button>
          <button onClick={() => nudge(500)}>+0.5 s</button>
        </span>
        <button onClick={() => player.playing && setOffset(Math.round(player.positionMs() - first.startMs))} disabled={!player.playing}>“{first.text.slice(0, 32)}” starts now</button>
      </div>
      <div className="row end">
        {onBack && <button className="link" onClick={onBack}>Different lyrics</button>}
        <button className="primary" data-testid="use-song" disabled={!!busy} onClick={() => { player.pause(); onSave(offset ? shiftSong(song, offset) : song) }}>{busy ?? saveLabel}</button>
      </div>
    </div>
  )
}
