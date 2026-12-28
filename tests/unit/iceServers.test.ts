import { expect, it } from 'vitest'
import { parseIceServers } from '../../server/iceServers.ts'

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
