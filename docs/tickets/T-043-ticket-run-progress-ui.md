# T-043: Ticket run progress UI

## Goal

Make the QA loop visible. The ticket table should show real-time run phase (Coding / Testing / iteration count). Clicking a ticket opens a two-panel modal: left sidebar lists each step (Coding 1, Testing 1, Coding 2…), clicking a step shows its full log in the main panel.

Builds on T-041. Requires changes across the script, API, and UI.

---

## Work

### 1. Update `scripts/run-tickets.sh` — write structured status files

At each phase transition, write `$LOG_DIR/${ticket_id}-status.json`:

```json
{
  "phase": "testing",
  "iteration": 2,
  "steps": [
    { "id": "coding-1", "label": "Coding 1", "logFile": "T-040-coding-1.log", "status": "done" },
    { "id": "testing-1", "label": "Testing 1", "logFile": "T-040-testing-1.log", "status": "failed" },
    { "id": "coding-2", "label": "Coding 2", "logFile": "T-040-coding-2.log", "status": "running" }
  ]
}
```

Valid `phase` values: `"coding"`, `"testing"`, `"done"`, `"failed"`.
Valid `status` values per step: `"pending"`, `"running"`, `"done"`, `"failed"`.

Write the status file at every transition:
- Before first coding agent run: `{ phase: "coding", iteration: 1, steps: [{ id: "coding-1", ..., status: "running" }] }`
- After coding agent completes (before QA): update coding-N step to `"done"`, add testing-N step as `"running"`
- After QA passes: update testing-N to `"done"`, set `phase: "done"`
- After QA fails (and iterations remain): update testing-N to `"failed"`, add coding-(N+1) as `"running"`
- After all iterations exhausted: set `phase: "failed"`, last step `"failed"`

Redirect per-step log output to named log files:
- Coding agent output → `$LOG_DIR/${ticket_id}-coding-N.log`
- QA agent output → `$LOG_DIR/${ticket_id}-testing-N.log`

The existing `${ticket_id}.log` (full combined log) can remain as-is for debugging.

---

### 2. Add API routes in `packages/api/src/routes/projects.ts` (or a new `tickets.ts` route file)

**`GET /api/projects/:id/tickets/:ticketId/run-status`**

- Look up project by `id`, resolve its `directory`
- Read `<directory>/logs/${ticketId}-status.json`
- If file doesn't exist: return `{ phase: null, iteration: 0, steps: [] }`
- If file exists: return parsed JSON

**`GET /api/projects/:id/tickets/:ticketId/run-log/:stepId`**

- Look up project, resolve directory
- `stepId` is e.g. `coding-1`, `testing-2`
- Read `<directory>/logs/${ticketId}-${stepId}.log`
- If file doesn't exist: return `{ content: '' }`
- Return `{ content: string }` (raw text, no transformation)

Also update **`GET /api/projects/:id/tickets/queue`** to include `runStatus` in each ticket entry:
- For each ticket, check if `${ticketId}-status.json` exists in the logs dir
- If yes, include `runStatus: { phase, iteration }` in the ticket object; if no, `runStatus: null`
- This lets the table show live state without a separate per-ticket poll

---

### 3. Update `packages/app/src/api.ts`

Add:
```typescript
ticketRunStatus: (projectId: string, ticketId: string) =>
  fetchJSON<{ phase: string | null; iteration: number; steps: RunStep[] }>(`${BASE}/projects/${projectId}/tickets/${ticketId}/run-status`),

ticketRunLog: (projectId: string, ticketId: string, stepId: string) =>
  fetchJSON<{ content: string }>(`${BASE}/projects/${projectId}/tickets/${ticketId}/run-log/${stepId}`),
```

Define `RunStep` type (or import from shared if added there):
```typescript
type RunStep = {
  id: string
  label: string
  logFile: string
  status: 'pending' | 'running' | 'done' | 'failed'
}
```

---

### 4. Update `packages/app/src/components/project-settings.tsx`

#### Ticket table — status badge

The `ticketQueue` response now includes `runStatus` per ticket. Replace the current `Done / Pending` badge with a richer status badge:

| Condition | Badge text | Color |
|---|---|---|
| `ticket.completed` | Done | green |
| `runStatus.phase === 'failed'` | Failed | red |
| `runStatus.phase === 'coding'` | Coding (N) | yellow |
| `runStatus.phase === 'testing'` | Testing (N) | blue |
| `runStatus.phase === 'done'` | Done | green |
| no runStatus | Pending | gray |

Where N is `runStatus.iteration`.

Enable polling on the `ticketQueue` query while any ticket has an active phase:
```typescript
refetchInterval: ticketQueue?.tickets.some(t => t.runStatus?.phase && !['done','failed'].includes(t.runStatus.phase)) ? 2000 : false,
```

Remove the separate "Progress" button column — clicking the row opens the run modal instead. (Row click currently opens the editor modal; gate this: if the ticket has an active or completed run, open the run modal; otherwise open the editor.)

#### Replace the progress modal with the two-panel run modal

State: `progressTicketId` already exists. Add `selectedStepId: string | null`.

**Layout:** Wide modal (`w-[900px] max-h-[80vh] flex`).

**Left panel** (`w-48 shrink-0 border-r border-gray-700 overflow-y-auto`):
- Header: ticket ID + phase badge
- List of steps from `runStatus.steps`
- Each step: label ("Coding 1", "Testing 1"…) + status indicator dot (gray=pending, yellow=running, green=done, red=failed)
- Clicking a step sets `selectedStepId`
- Highlight the selected step
- Auto-select the most recent non-pending step on open and when new steps appear

**Right panel** (`flex-1 overflow-y-auto`):
- If no step selected: prompt "Select a step to view its output"
- If step selected: fetch log via `ticketRunLog` query (enable `refetchInterval: 2000` if step status is `"running"`)
- Render log content in a `<pre>` block, monospace, small text, dark background
- Auto-scroll to bottom when content updates and the step is still running

**Queries inside the modal:**
```typescript
const { data: runStatus } = useQuery({
  queryKey: ['ticketRunStatus', projectId, progressTicketId],
  queryFn: () => projectsApi.ticketRunStatus(projectId, progressTicketId),
  enabled: !!progressTicketId,
  refetchInterval: 2000,
})

const { data: logData } = useQuery({
  queryKey: ['ticketRunLog', projectId, progressTicketId, selectedStepId],
  queryFn: () => projectsApi.ticketRunLog(projectId, progressTicketId, selectedStepId!),
  enabled: !!selectedStepId,
  refetchInterval: selectedStepId && runStatus?.steps.find(s => s.id === selectedStepId)?.status === 'running' ? 2000 : false,
})
```

---

## Constraints

- The `ticketProgress` API endpoint and query can be removed — superseded by `run-status` and `run-log`.
- If `run-status` returns `{ phase: null }` (no run yet), the modal should show "No run data yet."
- Log files may be large — no need to paginate; just stream the full content. The `<pre>` block handles overflow.
- Do not show the run modal for tickets that have never been run and have no status file — clicking those opens the editor as before.

---

## QA Flows

> This section is for the QA runner agent, not for you to implement. Do not write test files or test infrastructure based on this section.

- Ticket table shows "Pending" for tickets with no run, "Done" for completed tickets
- While a ticket is running (coding phase), the status badge updates to "Coding (1)" without page refresh
- Clicking a running or completed ticket opens the two-panel modal
- Left sidebar lists all steps; clicking "Coding 1" shows its log output in the right panel
- While a step is running, the log panel updates automatically
- After run completes, status badge shows "Done" (pass) or "Failed" (fail)

---

## Doc Changes

**ENGINEERING.md** — update the QA Loop subsystem note to mention structured status files and the run progress UI.

**ENGINEERING_ZOOMED.md** — document the status JSON shape, per-step log file naming convention, and the two new API endpoints.

**PRODUCT.md** — no change.

**PRODUCT_ZOOMED.md** — no change.

## Changes

- `scripts/run-tickets.sh` — added `run_status_reset`, `run_status_add_step`, `run_status_set_last`, `run_status_write` helpers (global `RUN_STEPS` bash array); status JSON written at every phase transition; coding agent output redirected to `<ticketId>-coding-N.log` with timestamped tool events; QA agent output renamed from `-qa-N.log` to `-testing-N.log`
- `packages/api/src/routes/server.ts` — added `GET /api/projects/:id/tickets/:ticketId/run-status` and `GET /api/projects/:id/tickets/:ticketId/run-log/:stepId`; updated queue endpoint to include `runStatus: { phase, iteration } | null` per ticket; fixed queue parser to strip `❌` prefix from filenames
- `packages/app/src/api.ts` — exported `RunStep` type; added `ticketRunStatus` and `ticketRunLog` methods; updated `ticketQueue` return type to include `runStatus`
- `packages/app/src/components/project-settings.tsx` — replaced old `progressData` query with `runStatus`/`logData` queries; added `selectedStepId` state; step auto-select and reset effects; auto-scroll `logPanelRef`; two-panel run modal (sidebar + log panel); richer ticket table badges; polling via `refetchInterval` callback
- `ENGINEERING.md` — updated QA Loop subsystem note
- `ENGINEERING_ZOOMED.md` — added status JSON shape, log naming convention, new API endpoint descriptions
