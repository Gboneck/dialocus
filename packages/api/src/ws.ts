import type { FastifyInstance } from 'fastify'
import type { WebSocket } from '@fastify/websocket'
import { SendMessageSchema } from '@dialocus/shared'
import type { Mode, Message } from '@dialocus/shared'
import { getDb } from './db.js'
import { getRedis } from './redis.js'
import { runClaude } from './claude-runner.js'
import Redis from 'ioredis'

export function registerWsRoutes({ app }: { app: FastifyInstance }): void {
  app.get('/ws/threads/:threadId', { websocket: true }, (socket: WebSocket, req) => {
    const { threadId } = req.params as { threadId: string }
    let subscriberRedis: Redis | null = null
    let stopped = false

    async function startSubscription(lastEventId?: string) {
      // Create a dedicated Redis connection for blocking reads
      const mainRedis = getRedis()
      const opts = mainRedis.options
      subscriberRedis = new Redis({
        host: opts.host,
        port: opts.port,
        password: opts.password,
        username: opts.username,
        db: opts.db,
        tls: opts.tls,
        maxRetriesPerRequest: null, // Required for blocking commands
      })

      const streamKey = `thread:${threadId}:events`
      let currentId = lastEventId ?? '$'

      // If resuming, first replay missed events via XRANGE
      if (lastEventId && lastEventId !== '$') {
        try {
          const missed = await subscriberRedis.xrange(streamKey, `(${lastEventId}`, '+')
          for (const [id, fields] of missed) {
            const type = fields[fields.indexOf('type') + 1]
            const data = fields[fields.indexOf('data') + 1]
            sendToClient(socket, { id, type, data })
            currentId = id
          }
        } catch (err) {
          console.error(`[ws] XRANGE error for thread ${threadId}:`, err)
        }
      }

      // Blocking read loop
      while (!stopped) {
        try {
          const results = await (subscriberRedis as any).xread(
            'BLOCK', 5000,
            'COUNT', 50,
            'STREAMS', streamKey, currentId,
          ) as [string, [string, string[]][]][] | null
          if (!results) continue
          for (const [, entries] of results) {
            for (const [id, fields] of entries) {
              const type = fields[fields.indexOf('type') + 1]
              const data = fields[fields.indexOf('data') + 1]
              sendToClient(socket, { id, type, data })
              currentId = id
              if (type === 'done') {
                // Stream complete — stop blocking
                stopped = true
                break
              }
            }
            if (stopped) break
          }
        } catch (err) {
          if (stopped) break
          console.error(`[ws] XREAD error for thread ${threadId}:`, err)
          // Brief pause before retry
          await new Promise((r) => setTimeout(r, 1000))
        }
      }
    }

    socket.on('message', async (raw: Buffer | string) => {
      try {
        const msg = JSON.parse(typeof raw === 'string' ? raw : raw.toString())

        if (msg.type === 'resume') {
          // Client reconnecting — replay from last seen event ID
          startSubscription(msg.lastEventId)
        }

        if (msg.type === 'send') {
          const input = SendMessageSchema.parse({ content: msg.content })

          const thread = await getDb().collection('threads').findOne({ id: threadId })
          if (!thread) {
            socket.send(JSON.stringify({ type: 'error', data: JSON.stringify({ error: 'Thread not found' }) }))
            return
          }

          const project = await getDb().collection('projects').findOne({ id: thread.projectId })
          if (!project) {
            socket.send(JSON.stringify({ type: 'error', data: JSON.stringify({ error: 'Project not found' }) }))
            return
          }

          const mode = thread.mode as Mode
          const cwd = (project.workingDirectory ?? project.directory) as string
          const sessionId = thread.claudeSessionId as string | null

          // Store user message
          const userMessage: Message = {
            role: 'user',
            content: input.content,
            timestamp: new Date().toISOString(),
          }
          await getDb().collection('threads').updateOne(
            { id: threadId },
            {
              $push: { messages: userMessage } as any,
              $set: { updatedAt: new Date().toISOString() },
            },
          )

          // Publish user message event to Redis
          const redis = getRedis()
          const streamKey = `thread:${threadId}:events`
          await redis.xadd(streamKey, '*', 'type', 'user-message', 'data', JSON.stringify(userMessage))
          await redis.expire(streamKey, 86400)

          // Start subscription if not already running
          if (!subscriberRedis) {
            startSubscription()
          }

          // Spawn Claude (detached — runs to completion regardless of WS state)
          runClaude({
            threadId,
            message: input.content,
            mode,
            sessionId,
            cwd,
          })
        }
      } catch (err) {
        console.error(`[ws] Message parse error:`, err)
      }
    })

    socket.on('close', () => {
      stopped = true
      if (subscriberRedis) {
        subscriberRedis.disconnect()
        subscriberRedis = null
      }
      // Do NOT kill Claude process — it runs to completion
    })
  })
}

function sendToClient(socket: WebSocket, event: { id: string; type: string; data: string }): void {
  if (socket.readyState === socket.OPEN) {
    socket.send(JSON.stringify(event))
  }
}
