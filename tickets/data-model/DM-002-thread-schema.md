---
id: DM-002
title: Thread schema
status: todo
priority: high
depends_on: [DM-001]
---

Define the Thread data model.

## Fields

- `id` — UUID
- `projectId` — references parent project
- `title` — string (auto-generated or user-provided)
- `engineerMode` — boolean, default false
- `contextIds` — array of context IDs attached at creation
- `createdAt` — timestamp
- `updatedAt` — timestamp

## Acceptance criteria

- Zod schema defined and exported
- CRUD operations: create, get by id, list by project, delete
- Delete removes the thread and all its messages (cascade)
- `engineerMode` can be toggled on an existing thread (but only if parent project has a working directory)
