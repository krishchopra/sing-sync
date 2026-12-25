// The singing engine in the plainest possible room, so it can be tested apart from the app.
import http from 'node:http'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { WebSocketServer } from 'ws'

const bundle = await build({
  entryPoints: [fileURLToPath(new URL('./client.ts', import.meta.url))],
  bundle: true, write: false, format: 'esm', target: 'es2023',
})
const server = http.createServer((req, res) => {
  const js = req.url === '/client.js'
  res.setHeader('content-type', js ? 'text/javascript' : 'text/html')
  res.end(js ? bundle.outputFiles[0].text : '<!doctype html><link rel="icon" href="data:,"><body><script type="module" src="/client.js"></script>')
})
const rooms = new Map<string, Set<import('ws').WebSocket>>()
new WebSocketServer({ server }).on('connection', (socket, req) => {
  const room = rooms.get(req.url!) ?? new Set()
  rooms.set(req.url!, room.add(socket))
  socket.on('message', (m) => room.forEach((s) => { if (s !== socket) s.send(m.toString()) }))
  socket.on('close', () => room.delete(socket))
})
server.listen(Number(process.env.PORT), '127.0.0.1')
