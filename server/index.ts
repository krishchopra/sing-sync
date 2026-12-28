import { createReadStream, existsSync, statSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, normalize, resolve, sep } from 'node:path'
import { hasRelay } from './iceServers.ts'
import { createRooms } from './rooms.ts'

const DIST = resolve(import.meta.dirname, '../dist')
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.wasm': 'application/wasm',
}

const rooms = createRooms()

const server = createServer((req, res) => {
  if (rooms.handleHttp(req, res)) return
  if (req.url === '/health') return void res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }).end(JSON.stringify({ ok: true, relay: hasRelay(), people: rooms.peopleOnline() }))
  if (req.method !== 'GET' && req.method !== 'HEAD') return void res.writeHead(405).end()
  let path: string
  try {
    path = decodeURIComponent((req.url ?? '/').split('?')[0])
  } catch {
    return void res.writeHead(400).end()
  }
  let file = normalize(join(DIST, path))
  const inside = file === DIST || file.startsWith(DIST + sep)
  if (!inside || !existsSync(file) || !statSync(file).isFile()) {
    // Room links such as /r/abc are handled by the app. A missing asset is a real 404.
    if (extname(path)) return void res.writeHead(404).end('Not found')
    file = join(DIST, 'index.html')
  }
  res.writeHead(200, {
    'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
    'Content-Length': statSync(file).size,
    'Cache-Control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
  })
  if (req.method === 'HEAD') return void res.end()
  createReadStream(file).pipe(res)
})

rooms.attach(server)
const port = Number(process.env.PORT ?? 3000)
server.listen(port, () => console.log(`sing-sync is running at http://localhost:${port}`))
