import type { Server } from 'node:http'
import react from '@vitejs/plugin-react'
import type { Plugin } from 'vite'
import { defineConfig } from 'vitest/config'
import { createRooms } from './server/rooms.ts'

/** Runs the room server inside `npm run dev`, on the same port as the app. */
function roomServer(): Plugin {
  return {
    name: 'sing-sync-rooms',
    configureServer(vite) {
      if (!vite.httpServer) return
      const rooms = createRooms()
      rooms.attach(vite.httpServer as Server)
      vite.middlewares.use((req, res, next) => {
        if (!rooms.handleHttp(req, res)) next()
      })
    },
  }
}

export default defineConfig({
  plugins: [react(), roomServer()],
  test: { include: ['tests/unit/**/*.test.ts', 'src/**/*.test.ts'] },
})
