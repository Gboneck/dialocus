# T-012: Fix Streaming State — Reload Loss + Cross-Thread Bleed

## Problem

Two bugs caused by `isStreaming` being managed as independent local state in `message-panel.tsx` instead of being driven by the actual WebSocket connection status:

### Bug 1: Reload loses streaming indicator
When the page reloads while an agent is working:
- `useThreadChat` reconnects via localStorage turnKey and sets `chatStatus = 'streaming'`
- But `message-panel.tsx` initializes `isStreaming = false` via `useState`
- The streaming UI (Thinking.../tool activity, disabled composer) never shows
- User has no idea the agent is still working

### Bug 2: All threads show "Thinking..." / disabled input
When thread A is streaming and user switches to thread B:
- `isStreaming = true` was set by `handleSend` for thread A
- React reuses the `MessagePanel` component, so `isStreaming` persists
- Thread B (idle) shows "Thinking..." and has its composer disabled
- Switching to any thread shows the streaming state

## Solution

Use `chatStatus` from `useThreadChat` as the single source of truth for streaming state. Remove the separate `isStreaming` state variable.

### Changes to `packages/app/src/hooks/useThreadChat.ts`

Reset `status` to `'idle'` when `threadId` changes. Currently the cleanup function closes the WS but doesn't reset state, so the stale `'streaming'` status carries to the next thread.

In the `useEffect` that depends on `threadId`, add `setStatus('idle')` at the start before checking localStorage:

```typescript
useEffect(() => {
  if (!threadId) return
  setStatus('idle')  // Reset for new thread
  const pendingTurnKey = localStorage.getItem(STORAGE_PREFIX + threadId)
  if (pendingTurnKey) {
    connectToTurn(pendingTurnKey)  // This sets status to 'streaming'
  }
  return () => { ... }
}, [threadId])
```

Also reset streaming-related state (`streamingContent`, `toolActivity`, `streamError`) — but these live in `message-panel.tsx`, so either:
- Move them into `useThreadChat` (cleaner), or
- Reset them in `message-panel.tsx` via a `useEffect` on `threadId`

The simpler approach: add a `useEffect` in `message-panel.tsx` that resets `streamingContent`, `streamError`, and `toolActivity` when `params.threadId` changes.

### Changes to `packages/app/src/components/message-panel.tsx`

1. **Remove `isStreaming` state variable.** Derive it from `chatStatus`:
   ```typescript
   const isStreaming = chatStatus === 'streaming'
   ```

2. **Remove `setIsStreaming(true)` from `handleSend`** — `useThreadChat.connectToTurn` already sets `chatStatus = 'streaming'`.

3. **Remove `setIsStreaming(false)` from `onDone`** — `useThreadChat.cleanup` already sets `chatStatus = 'idle'`.

4. **Add a reset effect when threadId changes:**
   ```typescript
   useEffect(() => {
     setStreamingContent('')
     setStreamError(null)
     setToolActivity(null)
   }, [params.threadId])
   ```

## Verification
1. **Reload test:** Start a conversation that triggers tool use. Reload the page mid-stream. Should see tool activity / "Thinking..." indicator and disabled composer.
2. **Cross-thread test:** Start a conversation in thread A. While agent is working, switch to thread B. Thread B should show idle state (no "Thinking...", composer enabled). Switch back to thread A — should show streaming state.
3. **Normal flow:** Send a message. Should see streaming indicator → tool activity → response appears → indicator clears. Same as before.
