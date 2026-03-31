# T-027: Stop message

## Goal
Allow the user to stop a Claude response that is currently streaming. Killing the process discards the partial response and clears the Claude session so the next message starts fresh.

## Backend

### Change process tracking in `claude-runner.ts`

Replace `activeProcesses` (currently `Set<ChildProcess>`) with a `Map<string, ChildProcess>` keyed by `turnKey`. Update `runClaude` to `activeProcesses.set(turnKey, child)` and delete by turnKey on close. Update `stopAllChatProcesses` to iterate the map values.

### Export `stopTurn` function from `claude-runner.ts`

```ts
export async function stopTurn(turnKey: string, threadId: string): Promise<boolean>
```

1. Look up the process in the map by `turnKey`
2. If not found, return `false`
3. Send `SIGTERM` to the process
4. Remove from the map
5. Null out `claudeSessionId` on the thread: `$set: { claudeSessionId: null }`
6. Pop the last user message from the thread (since we're discarding the turn): `$pop: { messages: 1 }`
   - Only pop if the last message is `role: 'user'` — read the thread first to confirm
7. Publish `done` event for the turnKey so the WebSocket closes cleanly
8. Return `true`

### Add stop endpoint in `routes/chat.ts`

```
POST /api/threads/:id/stop
```

**Request body:** `{ turnKey: string }`

Call `stopTurn(turnKey, id)`. Return `{ ok: true }` if stopped, 404 if turn not found.

## Shared

### Add to API types in `packages/shared`

Add a `StopMessageSchema` for the request body:
```ts
export const StopMessageSchema = z.object({ turnKey: z.string() })
```

## Frontend

### Add stop to API client (`api.ts`)

```ts
stop: (threadId: string, turnKey: string) =>
  fetchJSON<{ ok: boolean }>(`/api/threads/${threadId}/stop`, {
    method: 'POST',
    body: JSON.stringify({ turnKey }),
  }),
```

Add to `chatApi`.

### Add `stopTurn` to `useThreadChat`

Expose a `stopTurn` function from the hook. It should:
1. Call `chatApi.stop(threadId, turnKey)` (turnKey is already stored in localStorage)
2. Close the WebSocket
3. Call `cleanup()` (sets status to idle, clears localStorage)

Return it alongside `sendMessage` and `status` from the hook.

### Wire up stop in `message-panel.tsx`

1. Get `stopTurn` from `useThreadChat`
2. Pass `onStop={stopTurn}` and `isStreaming` to `Composer`
3. On done/stop, invalidate the thread query so the optimistic user message gets cleared if it was popped

### Stop button in `composer.tsx`

When `isStreaming` is true, show a stop button instead of (or alongside) the textarea. The button:
- Square stop icon (solid `■` character is fine) in a rounded button
- Centered in the composer area
- Calls `onStop` on click
- Style: `bg-gray-600 hover:bg-gray-500 text-white rounded-full w-8 h-8 flex items-center justify-center`

The textarea remains visible and editable during streaming (user can type their next message) — the stop button sits to the right of the textarea.

### Update Composer props

```ts
interface ComposerProps {
  onSend: (content: string) => void
  onStop?: () => void
  disabled: boolean
  isStreaming: boolean
}
```

Show the stop button when `isStreaming` is true and `onStop` is provided.
