import { createHmac } from 'node:crypto'
import type { RoomState } from '../src/shared/protocol.ts'

type IceServers = RoomState['iceServers']

const STUN: IceServers = [{ urls: 'stun:stun.l.google.com:19302' }]

/**
 * Reads ICE_SERVERS. Relay dashboards often show the list as JavaScript, with unquoted keys and
 * trailing commas, so that works as well as strict JSON. Returns null if it can't be read.
 */
export function parseIceServers(raw: string): IceServers | null {
  const list = raw.slice(raw.indexOf('['), raw.lastIndexOf(']') + 1)
  // Strings are matched first and kept, so "turn:host" is never mistaken for a key.
  const json = list
    .replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\/\/[^\n]*|([A-Za-z_]\w*)(?=\s*:)/g, (match, key) =>
      key ? `"${key}"` : match.startsWith('//') ? '' : match.startsWith("'") ? JSON.stringify(match.slice(1, -1)) : match)
    .replace(/,(\s*[\]}])/g, '$1')
  try {
    const value = JSON.parse(json)
    const ok = value.every((s: IceServers[number]) => [s.urls].flat().length > 0 && [s.urls].flat().every((u) => /^(stuns?|turns?):/.test(u)))
    return ok ? value : null
  } catch {
    return null
  }
}

const DAY_S = 24 * 60 * 60

/**
 * Our own relay (coturn with use-auth-secret): each login is signed with a secret both share and
 * stops working after a day, so nothing permanent ever reaches a browser.
 */
export function ownRelay(host: string, secret: string, now = Date.now()): IceServers {
  const username = `${Math.floor(now / 1000) + DAY_S}:sing-sync`
  const credential = createHmac('sha1', secret).update(username).digest('base64')
  return [
    { urls: `stun:${host}:3478` },
    // 443 over TCP gets through most networks that only allow web traffic.
    { urls: [`turn:${host}:3478?transport=udp`, `turn:${host}:3478?transport=tcp`, `turn:${host}:443?transport=tcp`], username, credential },
  ]
}

let cached: { raw: string; servers: IceServers } | null = null

export function iceServers(): IceServers {
  const { TURN_HOST, TURN_SECRET } = process.env
  if (TURN_HOST && TURN_SECRET) return [...STUN, ...ownRelay(TURN_HOST, TURN_SECRET)]
  const raw = process.env.ICE_SERVERS?.trim() ?? ''
  if (cached?.raw === raw) return cached.servers
  const parsed = raw ? parseIceServers(raw) : null
  if (raw && !parsed) console.error('ICE_SERVERS could not be read, so calls have no relay. Paste the whole list, from [ to ].')
  cached = { raw, servers: parsed ?? STUN }
  return cached.servers
}

export const hasRelay = () => iceServers().some((s) => [s.urls].flat().some((u) => u.startsWith('turn')))
