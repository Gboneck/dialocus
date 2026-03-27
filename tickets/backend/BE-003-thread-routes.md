---
id: BE-003
title: Thread CRUD routes
status: todo
priority: high
depends_on: [BE-001, DM-002]
---

REST routes for thread management within a project.

## Routes

- `POST /api/projects/:projectId/threads` — create thread (accepts title, contextIds)
- `GET /api/projects/:projectId/threads` — list threads for project
- `GET /api/threads/:id` — get thread by id
- `PUT /api/threads/:id` — update thread (title, engineerMode toggle)
- `DELETE /api/threads/:id` — delete thread and all its messages

## Acceptance criteria

- Enabling engineerMode fails if parent project has no workingDirectory
- Delete cascades to messages
