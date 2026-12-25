import { useRef, useState } from 'react'
import { other } from '../shared/song.ts'
import { useFrame } from './player.ts'
import type { RoomProps } from './Room.tsx'
import { Lyrics } from './Stage.tsx'
import { Timeline } from './Timeline.tsx'
import { encodeWav } from './wav.ts'

export function Finale({ session, state, names, onBack }: RoomProps & { onBack: () => void }) {
  const song = state.room!.song!
  const playhead = useRef<HTMLDivElement>(null)
  const [ms, setMs] = useState(0)
  const [saving, setSaving] = useState(false)
  const [problem, setProblem] = useState(false)
  const partner = names[other(state.me)]
  const playing = state.duet === 'playing'

  useFrame(() => {
    const now = session.duetPositionMs()
    if (playhead.current) playhead.current.style.left = `${Math.min(100, (now / song.durationMs) * 100)}%`
    const next = Math.floor(now / 50) * 50
    if (next !== ms) setMs(next)
  })

  async function save() {
    setSaving(true)
    setProblem(false)
    try {
      const url = URL.createObjectURL(encodeWav(await session.renderDuet()))
      const a = document.createElement('a')
      a.href = url
      a.download = `${song.title}, ${state.room!.people.A?.name ?? 'A'} and ${state.room!.people.B?.name ?? 'B'}.wav`.replace(/[\\/:*?"<>|]/g, '')
      a.click()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch {
      setProblem(true)
    }
    setSaving(false)
  }

  return (
    <div className="finale">
      <div className="cue" data-part="together">
        <h1>{playing ? 'You and ' + partner : 'Your duet is ready to hear'}</h1>
        <p className="cue-detail">
          {state.engine.duetReady ? (playing ? song.title : `Both voices, lined up. It plays for you and ${partner} together.`) : `Fetching ${partner}’s voice…`}
        </p>
      </div>
      {playing ? <Lyrics song={song} ms={ms} /> : (
        <div className="finale-actions">
          <button className="primary big" data-testid="play-duet" disabled={!state.engine.duetReady || state.duet === 'preparing'} onClick={() => session.playDuet()}>
            {state.duet === 'preparing' ? 'Mixing…' : 'Play our duet'}
          </button>
          <div className="row">
            <button onClick={() => session.start()} disabled={state.call !== 'connected'}>Sing it again</button>
            <button onClick={save} disabled={!state.engine.duetReady || saving}>{saving ? 'Saving…' : 'Save the recording'}</button>
            <button onClick={onBack}>Change song or parts</button>
          </div>
          {problem && <p className="problem" role="alert">The recording could not be saved. Try again in a few seconds.</p>}
        </div>
      )}
      <footer className="stage-bar">
        <Timeline song={song} playhead={playhead} />
        {playing && <div className="row end"><button onClick={() => session.stopDuet()}>Stop</button></div>}
      </footer>
    </div>
  )
}
