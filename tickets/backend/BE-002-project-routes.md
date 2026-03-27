---
id: BE-002
title: Project CRUD routes
status: todo
priority: high
depends_on: [BE-001, DM-001]
---

REST routes for project management.

## Routes

- `POST /api/projects` — create project
- `GET /api/projects` — list all projects
- `GET /api/projects/:id` — get project by id
- `PUT /api/projects/:id` — update project (name, workingDirectory, defaultContextIds)
- `DELETE /api/projects/:id` — delete project and all its threads/messages

## Acceptance criteria

- Input validated with Zod
- Returns structured errors on bad input
- Delete cascades to threads and messages
