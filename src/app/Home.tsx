import { useState, type FormEvent } from 'react'

const codeFrom = (text: string) => (/\/r\/([a-z0-9]+)/i.exec(text)?.[1] ?? text.trim()).toLowerCase()

export function Home({ invitedTo, onEnter }: { invitedTo: string | null; onEnter: (name: string, room: string | null) => Promise<void> }) {
  const [name, setName] = useState(() => localStorage.getItem('sing-sync-name') ?? '')
  const [room, setRoom] = useState(invitedTo ?? '')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  async function go(target: string | null) {
    if (!name.trim()) return setProblem('Add your name first, so your partner knows whose part is whose.')
    if (target !== null && !/^[a-z0-9]{4,32}$/.test(target)) return setProblem('That doesn’t look like a room link. Ask your partner to copy it again.')
    setBusy(true)
    setProblem(null)
    localStorage.setItem('sing-sync-name', name.trim())
    try {
      await onEnter(name.trim(), target)
    } catch (error) {
      setProblem((error as Error).message)
      setBusy(false)
    }
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    void go(invitedTo || room.trim() ? codeFrom(room) : null)
  }

  return (
    <main className="home">
      <Waves />
      <div className="home-body">
        <p className="wordmark">sing sync</p>
        <h1>{invitedTo ? 'You’re invited to sing' : 'Sing together, oceans apart'}</h1>
        <p className="lede">
          One of you leads and the other sings along in time. Swap whenever the song does, then hear both voices together at the end.
        </p>
        <form onSubmit={submit}>
          <label>
            Your name
            <input data-testid="name-input" value={name} onChange={(e) => setName(e.target.value)} maxLength={40} autoComplete="given-name" autoFocus={!name} />
          </label>
          {invitedTo && (
            <>
              <input type="hidden" data-testid="room-input" value={room} readOnly />
              <button className="primary" data-testid="join-room" disabled={busy}>{busy ? 'Joining…' : 'Join the room'}</button>
            </>
          )}
          {!invitedTo && (
            <>
              <button type="button" className="primary" data-testid="create-room" disabled={busy} onClick={() => go(null)}>
                {busy ? 'Opening…' : 'Start a room'}
              </button>
              <div className="join-row">
                <label>
                  Or join with a link
                  <input data-testid="room-input" value={room} onChange={(e) => setRoom(e.target.value)} autoCapitalize="none" autoComplete="off" spellCheck={false} />
                </label>
                <button type="button" data-testid="join-room" disabled={busy || !room.trim()} onClick={() => go(codeFrom(room))}>Join</button>
              </div>
            </>
          )}
          {problem && <p className="problem" role="alert">{problem}</p>}
        </form>
        <p className="fine">Wear headphones. Your browser will ask for your microphone and camera.</p>
      </div>
    </main>
  )
}

/** Two voices, crossing. */
function Waves() {
  const wave = (sign: number) => {
    let d = 'M-50 200'
    for (let x = -50; x < 1650; x += 170) d += ` q42.5 ${-sign * 120} 85 0 t85 0`
    return d
  }
  return (
    <svg className="waves" viewBox="0 0 1600 400" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <path d={wave(1)} className="wave-a" />
      <path d={wave(-1)} className="wave-b" />
    </svg>
  )
}
