# Dialocus — Planning Repo

Ticket-based planning source of truth for Dialocus, a single-user local AI chat app with project/thread organization, text contexts, and coding agent integration.

## Structure

- `PRODUCT.md` — High-level product document (v1 scope)
- `tickets/` — Implementation tickets organized by domain
- `CLAUDE.md` — Engineering standards for coding agents

## Ticket format

Each ticket is a markdown file with frontmatter:

```yaml
---
id: AREA-NNN
title: Short title
status: todo
priority: high | medium | low
depends_on: [AREA-NNN] # only when truly blocking
---
```

Followed by: summary, acceptance criteria, and optional notes/open questions.

## Domains

| Directory | Scope |
|-----------|-------|
| `data-model/` | Core schemas: projects, threads, messages, contexts |
| `backend/` | API server, routes, persistence |
| `frontend/` | UI components, layout, navigation |
| `engineer-mode/` | Coding agent routing and integration |
| `contexts/` | Context library, search, attachment |
| `memory/` | Thread memory compression |
| `providers/` | Anthropic/OpenAI provider switching |
| `screenshot-watcher/` | Desktop folder watcher |
| `agents/` | Agent spawning plumbing |
