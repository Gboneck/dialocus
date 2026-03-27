---
id: DM-001
title: Project schema
status: todo
priority: high
---

Define the core Project data model and persistence.

## Fields

- `id` — UUID
- `name` — string, required
- `workingDirectory` — optional absolute path to a local repo
- `defaultContextIds` — array of context IDs attached to new threads by default
- `createdAt` — timestamp
- `updatedAt` — timestamp

## Acceptance criteria

- Zod schema defined and exported
- MongoDB collection with CRUD operations via model class
- Projects with no `workingDirectory` cannot enable Engineer mode (enforced at the data layer or route layer — pick one, document which)
