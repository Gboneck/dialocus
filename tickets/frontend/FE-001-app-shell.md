---
id: FE-001
title: App shell and layout
status: todo
priority: high
---

Scaffold the frontend: Vite + React + TypeScript, TanStack Router, Tailwind, Zustand. Implement the Slack-clone shell layout.

## Layout

- Left sidebar: project list
- Right panel: thread feed for selected project/thread
- Bottom: composer

## Acceptance criteria

- Vite dev server starts and renders the shell
- TanStack Router with routes for `/` (redirects to first project) and `/projects/:projectId/threads/:threadId`
- Responsive enough to be usable on mobile via Tailscale
- Zustand store initialized for active project/thread selection
