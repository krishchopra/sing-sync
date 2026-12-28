import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Finale } from './Finale.tsx'
import { Lobby } from './Lobby.tsx'
import type { Session, SessionState } from './session.ts'
import { other, type Singer } from '../shared/song.ts'
import { Stage } from './Stage.tsx'

export interface RoomProps {
  session: Session
  state: SessionState
  names: Record<Singer, string>
}

const REFUSALS = {
  full: ['This room is full', 'Two people are already singing here. Start your own room instead.'],
  'not-found': ['This room has closed', 'Rooms close an hour after everyone leaves. Start a new one and send the new link.'],
  replaced: ['You joined from another tab', 'This tab has stopped so the two don’t clash.'],
}

export function Room({ session, onLeave }: { session: Session; onLeave: () => void }) {
  const state = useSyncExternalStore(session.subscribe, session.getState)
  const [backToSong, setBackToSong] = useState(false)
  const { phase } = state.engine

  useEffect(() => {
    if (phase !== 'finished') setBackToSong(false)
  }, [phase])

  if (state.status === 'refused') {
    const [title, text] = REFUSALS[state.refusal!]
    return (
      <main className="message">
        <h1>{title}</h1>
        <p>{text}</p>
        <button className="primary" onClick={onLeave}>Back to start</button>
      </main>
    )
  }
  if (!state.room) return <main className="message"><p>Opening the room…</p></main>

  const { me, room } = state
  const partner = session.partner
  const names = { [me]: 'You', [other(me)]: partner?.name ?? 'Your partner' } as Record<Singer, string>
  const props: RoomProps = { session, state, names }
  const live = phase === 'starting' || phase === 'singing' || phase === 'handover'

  return (
    <div className="room" data-phase={phase}>
      <header>
        <p className="wordmark">sing sync</p>
        <CallStatus state={state} partnerName={partner?.name} />
        <button className="quiet" onClick={onLeave}>Leave</button>
      </header>
      <aside className="people">
        <Face singer={other(me)} name={partner?.name ?? 'Waiting for your partner'} stream={state.remoteVideo} lit={isLit(state, other(me))}
          empty={!partner ? 'They’ll appear here' : state.remoteVideo?.getVideoTracks().length ? null : 'Camera off'} />
        <Face singer={me} name={room.people[me]?.name ?? 'You'} stream={state.localVideo} mirrored lit={isLit(state, me)}
          empty={state.hasCamera && state.cameraOn ? null : 'Camera off'}>
          <div className="toggles">
            <button aria-pressed={state.micOn} onClick={() => session.toggleMic()}>{state.micOn ? 'Mute' : 'Unmute'}</button>
            {state.hasCamera && <button aria-pressed={state.cameraOn} onClick={() => session.toggleCamera()}>{state.cameraOn ? 'Hide me' : 'Show me'}</button>}
          </div>
        </Face>
      </aside>
      <main className="content">
        {!state.online && <p className="banner" role="status">Reconnecting to the room…</p>}
        {(state.notice || state.engine.error) && (
          <p className="banner" role="alert">
            {state.notice ?? state.engine.error} {state.notice && <button className="link" onClick={() => session.dismissNotice()}>Dismiss</button>}
          </p>
        )}
        {live ? <Stage {...props} /> : phase === 'duet' || (phase === 'finished' && !backToSong) ? <Finale {...props} onBack={() => setBackToSong(true)} /> : <Lobby {...props} />}
      </main>
    </div>
  )
}

/** Outlines whoever is meant to be singing right now. */
function isLit(state: SessionState, singer: Singer) {
  if (state.engine.phase !== 'singing') return false
  return state.engine.leader === singer
}

function CallStatus({ state, partnerName }: { state: SessionState; partnerName?: string }) {
  const { call, engine, route } = state
  const how = route === 'relay' ? 'Connected through the relay' : route === 'direct' ? 'Connected directly' : 'Connected'
  const text = {
    waiting: partnerName ? `${partnerName} is offline` : 'Waiting for your partner',
    connecting: `Connecting to ${partnerName ?? 'your partner'}…`,
    connected: engine.roundTripMs === null ? how : `${how}, ${Math.round(engine.roundTripMs)} ms round trip`,
    lost: 'Call dropped, reconnecting…',
  }[call]
  return <p className="call-status" data-testid="partner-status" data-state={call} data-route={route ?? ''}>{text}</p>
}

function Face(props: { singer: Singer; name: string; stream: MediaStream | null; mirrored?: boolean; lit: boolean; empty: string | null; children?: React.ReactNode }) {
  const video = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const el = video.current
    if (el && el.srcObject !== props.stream) {
      el.srcObject = props.stream
      if (props.stream) el.play().catch(() => {})
    }
  }, [props.stream])
  return (
    <figure className="face" data-singer={props.singer} data-lit={props.lit}>
      {/* Always muted: the engine plays all sound, so voices stay in time. */}
      <video ref={video} muted playsInline autoPlay data-mirrored={props.mirrored} hidden={props.empty !== null} />
      {props.empty && <p>{props.empty}</p>}
      <figcaption>{props.name}</figcaption>
      {props.children}
    </figure>
  )
}
