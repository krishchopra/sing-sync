import { useState } from 'react'
import { other, resolveLeaders, type Part, type Section, type Singer, type Song } from '../shared/song.ts'
import { AddSong } from './AddSong.tsx'
import { clock, linesIn, setLinePart, setPart, wholeId } from './lyrics.ts'
import type { RoomProps } from './Room.tsx'

export function Lobby({ session, state, names }: RoomProps) {
  const [adding, setAdding] = useState(false)
  const song = state.room!.song
  const partner = session.partner
  const partnerReady = !!song && partner?.loaded === song.audioUrl
  const connected = state.call === 'connected'

  const blocker = !partner ? 'Your partner needs to join first'
    : !connected ? `Waiting for the call with ${partner.name}`
    : state.track === 'loading' || !song ? 'Loading the song'
    : state.track === 'failed' ? 'The song didn’t load'
    : !partnerReady ? `Loading the song for ${partner.name}`
    : !song.sections.length ? 'This song has no sections'
    : null

  return (
    <div className="lobby">
      {!partner && <Invite />}
      {song && <SongSheet song={song} me={state.me} names={names} onChange={(s) => session.setSong(s)} onAdd={() => setAdding(true)} />}
      <footer className="start-bar">
        <label className="check">
          <input type="checkbox" checked={state.headphones} onChange={(e) => session.setHeadphones(e.target.checked)} />
          <span>I’m wearing headphones{!state.headphones && <small>Without them, the music leaks into your mic and your voice will sound rougher.</small>}</span>
        </label>
        <div className="start">
          {blocker && <p role="status">{blocker}{state.track === 'failed' && <button className="link" onClick={() => session.retryTrack()}>Try again</button>}</p>}
          <button className="primary" data-testid="start-song" disabled={!!blocker} onClick={() => session.start()}>Start singing</button>
        </div>
      </footer>
      {adding && <AddSong session={session} onClose={() => setAdding(false)} />}
    </div>
  )
}

function Invite() {
  const [copied, setCopied] = useState(false)
  const link = `${location.origin}${location.pathname}`
  async function copy() {
    try {
      await navigator.clipboard.writeText(link)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch {
      getSelection()?.selectAllChildren(document.getElementById('invite-link')!)
    }
  }
  return (
    <section className="invite">
      <div>
        <h2>Send this link to your partner</h2>
        <p id="invite-link">{link}</p>
      </div>
      <button onClick={copy}>{copied ? 'Copied' : 'Copy link'}</button>
    </section>
  )
}

interface SheetProps {
  song: Song
  me: Singer
  names: Record<Singer, string>
  onChange: (song: Song) => void
  onAdd: () => void
}

function SongSheet({ song, me, names, onChange, onAdd }: SheetProps) {
  const leaders = resolveLeaders(song)
  // A verse with one line handed to the other singer is several sections, shown under one heading.
  const groups: { section: Section; leader: Singer }[][] = []
  song.sections.forEach((section, i) => {
    const last = groups.at(-1)
    if (last && wholeId(last[0].section.id) === wholeId(section.id)) last.push({ section, leader: leaders[i] })
    else groups.push([{ section, leader: leaders[i] }])
  })
  return (
    <section className="sheet">
      <div className="sheet-head">
        <div>
          <h1>{song.title}</h1>
          <p>{[song.artist, clock(song.durationMs)].filter(Boolean).join(', ')}</p>
        </div>
        <button data-testid="change-song" onClick={onAdd}>Change song</button>
      </div>
      <p className="sheet-help">Choose who sings each part, or tap a single line to change just that line. Your choices are saved with the song.</p>
      <ol>
        {groups.map((pieces) => <SectionRow key={pieces[0].section.id} {...{ song, me, names, onChange, pieces }} />)}
      </ol>
    </section>
  )
}

function SectionRow({ song, pieces, me, names, onChange }: Omit<SheetProps, 'onAdd'> & { pieces: { section: Section; leader: Singer }[] }) {
  const options: Part[] = [me, 'together', other(me)]
  const label = (p: Part) => (p === 'together' ? 'Together' : names[p])
  const whole = pieces[0].section
  const mixed = pieces.length > 1
  const setAll = (p: Part) => onChange(pieces.reduce((s, x) => setPart(s, sectionOfLine(s, x.section.startMs), p), song))
  return (
    <li className="section">
      <div className="section-head">
        <h2>{whole.name}</h2>
        <div className="picker" role="group" aria-label={`Who sings ${whole.name}`}>
          {options.map((p) => (
            <button key={p} data-part={p} aria-pressed={!mixed && whole.part === p} data-testid={`part-${whole.id}-${p}`} onClick={() => setAll(p)}>{label(p)}</button>
          ))}
        </div>
      </div>
      {pieces.map(({ section, leader }) => (
        <div key={section.id} className="piece" data-part={section.part}>
          <ul className="lyrics">
            {linesIn(song, section).map((l) => (
              <li key={l.startMs}>
                <button
                  onClick={() => onChange(setLinePart(song, l.startMs, options[(options.indexOf(section.part) + 1) % 3]))}
                  aria-label={`${l.text}. ${label(section.part)}. Tap to change.`}
                >
                  <span>{l.text}</span>
                  <small>{label(section.part)}</small>
                </button>
              </li>
            ))}
          </ul>
          {section.part === 'together' && (
            <p className="leader">
              {leader === me ? `You lead, ${names[other(me)]} harmonizes.` : `${names[leader]} leads, you harmonize.`}{' '}
              <button className="link" onClick={() => onChange(setPart(song, section.id, 'together', other(leader)))}>Swap</button>
            </p>
          )}
        </div>
      ))}
    </li>
  )
}

const sectionOfLine = (song: Song, ms: number) => song.sections.find((s) => ms >= s.startMs && ms < s.endMs)!.id
