---
id: MM-001
title: Thread memory compression
status: todo
priority: high
depends_on: [DM-003]
---

Implement durable thread memory that compresses after passing a size threshold.

## Behavior

- Raw message history is always retained in the database.
- A separate `compressedMemory` field on the thread stores a compressed summary of older messages.
- When the active message count exceeds a configurable threshold, trigger compression:
  - Summarize older messages into a compressed representation using the active provider.
  - Store the compressed summary on the thread.
  - When building the prompt for new messages, use: compressed memory + recent raw messages (within the window).
- Compression is internal — no user-facing feed event, no UI indication.

## Acceptance criteria

- Configurable threshold (e.g., message count or token estimate)
- Compression runs automatically when threshold is exceeded on a new message
- Compressed memory is used as context prefix for subsequent messages
- Raw history remains queryable (the feed still shows all messages)
- Compression does not block the response — can run async after the message is sent

## Open questions

- Token-count-based vs message-count-based threshold — which is simpler to implement reliably?
