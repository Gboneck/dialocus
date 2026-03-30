# T-009: WebSocket + Redis — Decouple Chat from HTTP Lifecycle

## Problem
Claude processes are tied to the HTTP request lifecycle. If the client disconnects (page reload, phone lock, network hiccup), the Claude process gets SIGTERM'd mid-work. Partial responses are lost — they only existed in memory. The user sees their message but no response.

Current flow: POST request → spawn Claude → pipe stdout to SSE on the same response → kill on disconnect.

## Solution
Decouple the Claude process from the client connection using Redis Streams for persistence and WebSockets for real-time delivery.

## Architecture

```
Client ←— WebSocket ——→ API Server ←— Redis Streams ——→ Claude Process
```

1. Client sends message via WebSocket
2. API stores user message in MongoDB, spawns Claude as a detached child process
3. Claude process publishes stream events to a Redis Stream (key: `thread:<threadId>:events`)
4. WebSocket handler subscribes to the Redis Stream, pushes events to client
5. Client can disconnect and reconnect — on reconnect, replays missed events from Redis using last seen event ID

## Changes

### 1. Add Redis dependency

- Package: `ioredis`
- Connection config via env var: `REDIS_URL` (default: Redis Cloud URL)
- Add to `packages/api/package.json`
- Create `packages/api/src/redis.ts` — connection singleton, similar pattern to `db.ts`

### 2. WebSocket server (`packages/api/src/ws.ts`)

- Use `@fastify/websocket` plugin
- Register WS route: `ws://host/ws/threads/:threadId`
- On connection:
  - Subscribe to Redis Stream `thread:<threadId>:events` using `XREAD BLOCK`
  - If client sends `{ type: 'resume', lastEventId: '<id>' }`, replay from that ID using `XRANGE`
  - Forward all events from Redis to the WebSocket client
- On message from client `{ type: 'send', content: '...' }`:
  - Store user message in MongoDB
  - Spawn Claude process (see below)
  - Publish `{ type: 'user-message', ... }` to Redis Stream
- On WS close: stop the Redis subscription. Do NOT kill the Claude process.

### 3. Refactor Claude process spawning (`packages/api/src/routes/chat.ts` → `packages/api/src/claude-runner.ts`)

Extract Claude spawning into a standalone module that publishes to Redis instead of writing to `reply.raw`:

- `runClaude({ threadId, message, mode, sessionId, cwd })` — spawns the process
- On stdout events, publish to Redis Stream `thread:<threadId>:events`:
  - `{ type: 'assistant-chunk', content: '...' }`
  - `{ type: 'tool-activity', tool: '...', input: '...', status: 'running' | 'done' }` (from T-003)
  - `{ type: 'assistant-message', content: '...' }` (final)
  - `{ type: 'done' }`
  - `{ type: 'error', error: '...' }`
- On process exit: store assistant message in MongoDB, update session ID
- Track active processes in memory (for server shutdown cleanup)
- **Do NOT kill on client disconnect** — process runs to completion

### 4. Redis Stream structure

Key: `thread:<threadId>:events`
Each entry: `XADD thread:<threadId>:events * type <type> data <json>`

Set TTL on stream keys: `EXPIRE thread:<threadId>:events 86400` (24 hours). Old streams auto-clean.

Use Redis Stream IDs (timestamp-based) as event IDs for replay.

### 5. Frontend WebSocket client (`packages/app/src/hooks/useThreadSocket.ts`)

New hook replacing the current SSE fetch in `message-panel.tsx`:

```
const { send, status } = useThreadSocket(threadId, {
  onChunk: (content) => ...,
  onToolActivity: (tool, input, status) => ...,
  onAssistantMessage: (message) => ...,
  onError: (error) => ...,
  onDone: () => ...,
})
```

- Opens WebSocket to `ws://host/ws/threads/:threadId`
- On open: sends `{ type: 'resume', lastEventId }` if reconnecting
- Stores `lastEventId` in component state, updated with each received event
- Auto-reconnects on close (exponential backoff, max 5 retries)
- `send(content)` sends `{ type: 'send', content }` over the socket
- Expose `status`: 'connecting' | 'connected' | 'disconnected' | 'reconnecting'

### 6. Update MessagePanel (`packages/app/src/components/message-panel.tsx`)

- Replace the `chatApi.send()` + manual SSE parsing with `useThreadSocket`
- Show connection status indicator (small dot: green=connected, yellow=reconnecting, red=disconnected)
- On reconnect, events replay automatically — streaming content picks up where it left off

### 7. Keep HTTP endpoint as fallback (optional)

Keep `POST /api/threads/:id/messages` working but have it publish to Redis instead of writing to reply.raw. This keeps the API testable via curl. But the primary client path is WebSocket.

### 8. Remove kill-on-disconnect

Delete the `req.raw.on('close')` handler that sends SIGTERM (`chat.ts:228-232`). Claude processes now run to completion regardless of client state.

## Environment

Add to `packages/api/.env`:
```
REDIS_URL=redis://default:...@redis-xxxxx.c1.us-east-1-2.ec2.redns.redis-cloud.com:6379
```

## Out of Scope
- Multiple simultaneous viewers of the same thread (pubsub supports it but UI doesn't need it yet)
- Message editing/deletion
- Typing indicators
- Auth on WebSocket connections (single-user, local tool)

## Verification
- Send a message, reload page mid-response — response should continue and be visible after reload
- Send a message from mobile, lock phone for 30s, unlock — response should be there
- Send a message, close browser entirely, reopen — stored response should be in thread
- WebSocket reconnect indicator should show yellow then green on network blip
- `redis-cli XRANGE thread:<id>:events - +` should show all events for a thread
