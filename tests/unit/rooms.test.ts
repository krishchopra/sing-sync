import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, expect, it } from 'vitest'
import WebSocket from 'ws'
import { createRooms } from '../../server/rooms.ts'
import { syncTestSong } from '../../src/app/songs.ts'

let port = 0
const rooms = createRooms()
const server = createServer((req, res) => void (rooms.handleHttp(req, res) || res.writeHead(404).end()))
beforeAll(async () => {
  rooms.attach(server)
  await new Promise<void>((r) => server.listen(0, r))
  port = (server.address() as AddressInfo).port
})
afterAll(() => void server.close())

function client(room: string, token: string, opts: { create?: boolean; pageId?: string } = {}) {
  const ws = new WebSocket(`ws://localhost:${port}/ws`)
  const seen: any[] = []
  const waiting: { test: (m: any) => boolean; resolve: (m: any) => void }[] = []
  ws.on('message', (raw) => {
    const m = JSON.parse(raw.toString())
    seen.push(m)
    for (const w of waiting.filter((w) => w.test(m))) w.resolve(m)
  })
  ws.on('open', () => ws.send(JSON.stringify({ type: 'join', room, name: token, token, pageId: opts.pageId ?? token + '-page', create: opts.create })))
  return {
    ws,
    send: (m: object) => ws.send(JSON.stringify(m)),
    until: (test: (m: any) => boolean) => new Promise<any>((resolve) => {
      const found = seen.find(test)
      if (found) resolve(found)
      else waiting.push({ test, resolve })
    }),
  }
}

it('seats two people, relays signals and shares the song', async () => {
  const a = client('duet1', 'ann', { create: true })
  expect((await a.until((m) => m.type === 'joined')).me).toBe('A')
  const b = client('duet1', 'ben')
  expect((await b.until((m) => m.type === 'joined')).me).toBe('B')
  await a.until((m) => m.room?.people.B?.online)

  a.send({ type: 'signal', to: 'ben-page', data: { hi: 1 } })
  expect(await b.until((m) => m.type === 'signal')).toEqual({ type: 'signal', from: 'ann-page', data: { hi: 1 } })

  b.send({ type: 'set-song', song: syncTestSong })
  expect((await a.until((m) => m.room?.song)).room.song.id).toBe('sync-test')

  const c = client('duet1', 'cat')
  expect((await c.until((m) => m.type === 'refused')).reason).toBe('full')
})

it('keeps a seat through a refresh', async () => {
  const a = client('duet2', 'ann', { create: true })
  await a.until((m) => m.type === 'joined')
  const b = client('duet2', 'ben')
  await b.until((m) => m.type === 'joined')
  a.ws.close()
  await b.until((m) => m.room?.people.A?.online === false)
  const again = client('duet2', 'ann', { pageId: 'new-page' })
  expect((await again.until((m) => m.type === 'joined')).me).toBe('A')
  await b.until((m) => m.room?.people.A?.pageId === 'new-page')
})

it('does not open rooms that nobody created', async () => {
  expect((await client('nowhere', 'x').until((m) => m.type === 'refused')).reason).toBe('not-found')
})

it('stores audio only for people in the room, and rejects songs that point elsewhere', async () => {
  const a = client('duet3', 'ann', { create: true })
  await a.until((m) => m.type === 'joined')
  const url = `http://localhost:${port}/api/rooms/duet3/audio`
  const put = (token: string) => fetch(url, { method: 'PUT', headers: { 'x-room-token': token, 'content-type': 'audio/mpeg' }, body: new Uint8Array([1, 2, 3]) })
  expect((await put('stranger')).status).toBe(403)
  const { audioUrl } = (await (await put('ann')).json()) as { audioUrl: string }
  expect((await (await fetch(`http://localhost:${port}${audioUrl}`)).arrayBuffer()).byteLength).toBe(3)

  a.send({ type: 'set-song', song: { ...syncTestSong, audioUrl: 'https://evil.example/x.mp3' } })
  a.send({ type: 'set-song', song: { ...syncTestSong, title: 'Ours', audioUrl } })
  expect((await a.until((m) => m.room?.song)).room.song.title).toBe('Ours')
})
