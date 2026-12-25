import { useEffect, useState } from 'react'
import { Home } from './Home.tsx'
import { Room } from './Room.tsx'
import { Session } from './session.ts'

const roomFromPath = () => /^\/r\/([a-z0-9]+)\/?$/i.exec(location.pathname)?.[1].toLowerCase() ?? null

function newRoomCode() {
  const letters = 'abcdefghjkmnpqrstuvwxyz23456789'
  return Array.from(crypto.getRandomValues(new Uint8Array(10)), (n) => letters[n % letters.length]).join('')
}

export function App() {
  const [session, setSession] = useState<Session | null>(null)
  const [invitedTo, setInvitedTo] = useState(roomFromPath)

  useEffect(() => {
    const onPop = () => {
      setSession((s) => (s?.leave(), null))
      setInvitedTo(roomFromPath())
    }
    const onHide = () => session?.leave()
    addEventListener('popstate', onPop)
    addEventListener('pagehide', onHide)
    return () => {
      removeEventListener('popstate', onPop)
      removeEventListener('pagehide', onHide)
    }
  }, [session])

  async function enter(name: string, room: string | null) {
    const code = room ?? newRoomCode()
    const next = await Session.join({ room: code, name, create: room === null })
    if (roomFromPath() !== code) history.pushState(null, '', `/r/${code}`)
    setSession(next)
  }

  function leave() {
    session?.leave()
    setSession(null)
    setInvitedTo(null)
    history.pushState(null, '', '/')
  }

  return session ? <Room session={session} onLeave={leave} /> : <Home key={invitedTo} invitedTo={invitedTo} onEnter={enter} />
}
