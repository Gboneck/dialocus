---
id: DM-003
title: Message schema
status: todo
priority: high
depends_on: [DM-002]
---

Define the Message data model.

## Fields

- `id` — UUID
- `threadId` — references parent thread
- `role` — `user` | `assistant`
- `content` — string (text content)
- `attachments` — optional array of attachment objects (for screenshots etc.)
- `createdAt` — timestamp

## Notes

- Messages with `role: system` or internal operational events are NOT stored as messages. The feed shows only user and assistant messages.
- Attachment schema: `{ type: 'image', path: string, mimeType: string }`

## Acceptance criteria

- Zod schema defined and exported
- CRUD: create, list by thread (ordered by createdAt)
- Bulk delete by threadId (for thread deletion cascade)
