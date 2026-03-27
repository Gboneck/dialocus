import type { FastifyInstance } from 'fastify'
import { getScreenshotEmitter } from '../screenshot-watcher.js'

export function registerEventRoutes({ app }: { app: FastifyInstance }): void {
  // SSE endpoint for real-time events (screenshots, etc.)
  app.get('/events', async (req, reply) => {
    reply.raw.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    })
    reply.raw.write('\n')

    const emitter = getScreenshotEmitter()
    const handler = (data: { path: string; mimeType: string }) => {
      reply.raw.write(`event: screenshot\ndata: ${JSON.stringify(data)}\n\n`)
    }
    emitter.on('screenshot', handler)

    req.raw.on('close', () => {
      emitter.off('screenshot', handler)
    })
  })
}
