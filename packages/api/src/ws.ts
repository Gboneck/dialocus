import type { FastifyInstance } from 'fastify'
import type { WebSocket } from '@fastify/websocket'
import { getRedis } from './redis.js'
import Redis from 'ioredis'

export function registerWsRoutes({ app }: { app: FastifyInstance }): void {
  app.get('/ws/turns/:turnKey', { websocket: true }, (socket: WebSocket, req) => {
    const { turnKey } = req.params as { turnKey: string }
    const streamKey = `turn:${turnKey}:log`
    const channel = `turn:${turnKey}`
    let subscriberRedis: Redis | null = null
    let closed = false

    function sendEvent(event: { id?: string; type: string; data: string }): void {
      if (socket.readyState === socket.OPEN) {
        socket.send(JSON.stringify(event))
      }
    }

    async function start() {
      const mainRedis = getRedis()
      const opts = mainRedis.options

      // Replay any buffered events from the stream
      try {
        const existing = await mainRedis.xrange(streamKey, '-', '+')
        for (const [id, fields] of existing) {
          const type = fields[fields.indexOf('type') + 1]
          const data = fields[fields.indexOf('data') + 1]
          sendEvent({ id, type, data })
          // If the turn already finished, close immediately
          if (type === 'done') {
            socket.close()
            return
          }
        }
      } catch (err) {
        console.error(`[ws] XRANGE error for turn ${turnKey}:`, err)
      }

      // Subscribe to pub/sub for real-time events
      subscriberRedis = new Redis({
        host: opts.host,
        port: opts.port,
        password: opts.password,
        username: opts.username,
        db: opts.db,
        tls: opts.tls,
        maxRetriesPerRequest: null,
      })

      subscriberRedis.on('error', (err) => {
        console.error(`[ws] Subscriber Redis error for turn ${turnKey}:`, err.message)
      })

      subscriberRedis.subscribe(channel, (err) => {
        if (err) console.error(`[ws] Subscribe error for turn ${turnKey}:`, err)
      })

      subscriberRedis.on('message', (_ch: string, message: string) => {
        if (closed) return
        try {
          const parsed = JSON.parse(message)
          sendEvent({ type: parsed.type, data: parsed.data })
          if (parsed.type === 'done') {
            cleanup()
            socket.close()
          }
        } catch {
          // ignore parse errors
        }
      })
    }

    function cleanup() {
      closed = true
      if (subscriberRedis) {
        subscriberRedis.unsubscribe()
        subscriberRedis.quit().catch(() => {})
        subscriberRedis = null
      }
    }

    start()

    socket.on('close', cleanup)
  })
}
