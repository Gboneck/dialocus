---
id: BE-005
title: Context library routes
status: todo
priority: high
depends_on: [BE-001, DM-004]
---

REST routes for the global context library.

## Routes

- `POST /api/contexts` — create a context document
- `GET /api/contexts` — list all contexts (supports `?q=` search param)
- `GET /api/contexts/:id` — get context by id
- `PUT /api/contexts/:id` — update context
- `DELETE /api/contexts/:id` — delete context

## Acceptance criteria

- Search via `?q=` matches against title and content (case-insensitive)
- Deleting a context that is referenced by a project's defaults or a thread's contextIds succeeds (orphan references are fine — resolve at read time)
