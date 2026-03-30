# T-024: Run tickets from UI

## Goal
Add "Run Next" and "Run All" buttons to the Tickets subtab so users can trigger ticket execution from the UI instead of the terminal.

## Backend

### New endpoint: `POST /api/projects/:id/tickets/run`

Add to `packages/api/src/routes/server.ts`.

**Request body:**
```json
{ "mode": "next" | "all" }
```

**Behavior:**
1. Look up the project to get its directory
2. Look for `scripts/run-tickets.sh` in the project directory
3. If not found, return `404 { error: "No run-tickets.sh found in project" }`
4. Spawn the script: `bash scripts/run-tickets.sh` (mode "next") or `bash scripts/run-tickets.sh --all` (mode "all")
5. Spawn with `cwd` set to the project directory, detached, unref'd (fire-and-forget)
6. Return `{ ok: true }` immediately

No process tracking needed — the existing ticket queue polling + progress logs handle visibility.

### Frontend API client

Add to `packages/app/src/api.ts` in `projectsApi`:
```ts
runTickets: (id: string, mode: 'next' | 'all') =>
  fetchJSON<{ ok: boolean }>(`${BASE}/projects/${id}/tickets/run`, {
    method: 'POST',
    body: JSON.stringify({ mode }),
  }),
```

## Frontend

### Tickets subtab buttons

In `packages/app/src/components/project-settings.tsx`, add a button row above the ticket queue table in the tickets tab:

```
[Run Next]  [Run All]
```

- Both are plain bordered buttons matching the existing button style (like the Dev Server Start/Stop buttons)
- "Run Next" calls `runTickets(projectId, 'next')`
- "Run All" calls `runTickets(projectId, 'all')`
- Disable while mutation is pending, show "Running..." text
- After success, no special message needed — the queue table auto-refreshes via polling

Both buttons should be disabled when there are no pending tickets (i.e., all tickets have `completed: true`).
