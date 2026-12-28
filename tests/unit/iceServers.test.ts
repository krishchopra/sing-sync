import { expect, it } from 'vitest'
import { ownRelay, parseIceServers } from '../../server/iceServers.ts'

const want = [{ urls: 'stun:stun.example.org:80' }, { urls: 'turn:relay.example.org:443?transport=tcp', username: 'abc', credential: "x'y:z," }]

it('reads JSON and JavaScript forms of the same list', () => {
  expect(parseIceServers(JSON.stringify(want))).toEqual(want)
  expect(parseIceServers(`iceServers: [
      { urls: "stun:stun.example.org:80", },
      // a comment
      { urls: 'turn:relay.example.org:443?transport=tcp', username: "abc", credential: "x'y:z,", },
  ],`)).toEqual(want)
})
it('accepts an empty list, and refuses anything else', () => {
  expect(parseIceServers('[]')).toEqual([])
  for (const bad of ['', 'my-api-key', '[{"urls":"https://example.org"}]', '[{}]']) expect(parseIceServers(bad)).toBeNull()
})
it('signs a relay login that lasts a day', () => {
  const [, relay] = ownRelay('192.0.2.1', 'secret', 1_000_000_000)
  expect(relay.username).toBe('1086400:sing-sync')
  expect(relay.credential).toMatch(/^[A-Za-z0-9+/]{27}=$/)
  expect(relay.urls).toContain('turn:192.0.2.1:443?transport=tcp')
})
