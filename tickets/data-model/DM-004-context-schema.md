---
id: DM-004
title: Context document schema
status: todo
priority: high
---

Define the Context data model for the global text context library.

## Fields

- `id` — UUID
- `title` — string, required, searchable
- `content` — string (plain text), searchable
- `createdAt` — timestamp
- `updatedAt` — timestamp

## Acceptance criteria

- Zod schema defined and exported
- CRUD: create, get by id, update, delete, list all
- Search endpoint: query string matched against title and content (case-insensitive substring or full-text)
