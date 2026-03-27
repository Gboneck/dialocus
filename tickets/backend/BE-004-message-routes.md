---
id: BE-004
title: Message routes
status: todo
priority: high
depends_on: [BE-001, DM-003]
---

Routes for sending and listing messages in a thread.

## Routes

- `POST /api/threads/:threadId/messages` — send a user message (triggers agent response)
- `GET /api/threads/:threadId/messages` — list messages in a thread

## Acceptance criteria

- Sending a message stores the user message, invokes the active provider, stores the assistant response
- Messages returned in chronological order
- Supports streaming the assistant response back to the client (SSE or WebSocket — pick one)
