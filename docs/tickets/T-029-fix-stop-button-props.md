# T-029: Fix stop button not appearing in active threads

## Problem

The stop button never appears when a thread has messages. The `onStop` and `isStreaming` props are passed to `<Composer>` in the empty-thread render path (line 113) but omitted in the main thread render path (line 129).

## Fix

In `packages/app/src/components/message-panel.tsx` line 129, change:

```tsx
<Composer onSend={handleSend} disabled={isStreaming} />
```

to:

```tsx
<Composer onSend={handleSend} onStop={handleStop} disabled={isStreaming} isStreaming={isStreaming} />
```

## Verification

1. Start a thread and send a message that triggers a long streaming response
2. Confirm the stop button (solid square) appears in the composer while streaming
3. Click it — streaming should stop, partial response should be discarded
4. Confirm the composer returns to normal send state after stopping
