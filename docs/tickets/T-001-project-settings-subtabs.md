# T-001: Project Settings Subtabs

## Problem
The project settings page is unusable because the markdown editor takes up the entire screen. Project metadata fields are buried below a 60vh editor. Additionally, there's no way to see local ports, manage the dev server, or view the ticket queue.

## Solution
Split project settings into two subtabs: **Overview** (default) and **Context**.

## Overview Tab (default)

### Existing fields (move here)
- Project Name (text input)
- Directory (text input)
- Save Settings button
- Sync CLAUDE.md button
- Cancel button

### New: Port field
- Add `port` field to project schema (number, optional)
- Text input on the overview tab
- Saved alongside name/directory via the existing `updateMutation`

### New: Dev Server Controls
- Start button: runs `npm start` in the project's `directory` as a detached child process
- Stop button: kills processes on the configured port(s)
- Status indicator: show whether something is listening on the configured port
- API endpoints needed:
  - `POST /api/projects/:id/server/start` — spawns `npm start` in `project.directory`
  - `POST /api/projects/:id/server/stop` — kills processes on `project.port`
  - `GET /api/projects/:id/server/status` — checks if port is in use (poll or SSE)

### New: Ticket Queue Display
- Read-only view of the project's `docs/tickets/queue.txt`
- Read from filesystem: `<project.directory>/docs/tickets/queue.txt`
- Show each line, with completed tickets (checkmark prefix) visually distinguished
- API endpoint: `GET /api/projects/:id/tickets/queue`

## Context Tab

### Move existing editors here
- PRODUCT.md / ENGINEERING.md tabbed editors (the existing inner tabs stay as-is)
- MarkdownEditor component with `min-h-[60vh]`
- Word count indicator
- Save Docs button + success message

## Schema Changes

### Project schema (`packages/shared/src/schemas/project.ts`)
Add optional field:
- `port`: number (optional) — the local port this project runs on

## UI Structure

```
Project Settings
┌──────────┬──────────┐
│ Overview │ Context  │  ← top-level subtabs
└──────────┴──────────┘

Overview (default):
  ├── Project Name [input]
  ├── Directory [input]
  ├── Port [input]
  ├── Dev Server [Start] [Stop] ● Running on :3000
  ├── Ticket Queue (read-only list)
  └── [Save Settings] [Sync CLAUDE.md] [Cancel]

Context:
  ├── [PRODUCT.md] [ENGINEERING.md]  ← inner tabs
  ├── MarkdownEditor
  ├── word count
  └── [Save Docs]
```

## Implementation Notes
- Reuse the existing tab pattern (state-based with conditional rendering)
- The top-level subtab state is separate from the inner PRODUCT/ENGINEERING tab state
- Server process management should track child processes similarly to how `chat.ts` tracks Claude CLI processes (a Set of ChildProcess, killed on server shutdown)
- For stop: use `lsof -ti :PORT | xargs kill` or equivalent Node approach
- For status: check if port is in use via a quick TCP connect attempt
- Queue file path is `${project.directory}/docs/tickets/queue.txt`
