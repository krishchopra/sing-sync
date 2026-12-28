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

let cached: { raw: string; servers: IceServers } | null = null

export function iceServers(): IceServers {
  const raw = process.env.ICE_SERVERS?.trim() ?? ''
  if (cached?.raw === raw) return cached.servers
  const parsed = raw ? parseIceServers(raw) : null
  if (raw && !parsed) console.error('ICE_SERVERS could not be read, so calls have no relay. Paste the whole list, from [ to ].')
  cached = { raw, servers: parsed ?? STUN }
  return cached.servers
}

export const hasRelay = () => iceServers().some((s) => [s.urls].flat().some((u) => u.startsWith('turn')))
