# T-044: Ticket run state, lock, and log access fixes

## Goal

Three related problems in the ticket running UI:

1. **No running state** — buttons re-enable immediately after clicking Run (the process is detached, so `isPending` clears instantly). There's no way to tell a run is active without watching individual ticket badges.
2. **No concurrency protection** — clicking Run twice, opening two tabs, or calling the API directly spawns two simultaneous agents on the same ticket, corrupting queue.txt and log files.
3. **Log access broken** — completed tickets (✅ in queue.txt) with no status JSON (i.e. ran before T-043) have `hasRun = false`, so clicking the row opens the editor instead of the progress view. The separate progress button was also removed in T-043 — restore it.

## Work

### 1. Lockfile in run-tickets.sh

At the start of `run-tickets.sh`, before any work begins:

```bash
LOCK_FILE="logs/.running"

# Exit if already running
if [ -f "$LOCK_FILE" ]; then
  echo "ERROR: run already in progress (delete logs/.running to force unlock)"
  exit 1
fi

# Create lock, delete on exit (covers crashes via trap)
mkdir -p logs
touch "$LOCK_FILE"
trap 'rm -f "$LOCK_FILE"' EXIT
```

The `EXIT` trap runs on normal exit, `kill`, and uncaught errors — covers most crash scenarios. Does not survive `kill -9` or machine reboot (acceptable; UI provides force unlock for that).

### 2. API changes (`packages/api/src/routes/server.ts`)

**`GET /api/projects/:id/tickets/queue`** — add `isRunning: boolean` to the response:

```typescript
const lockPath = join(logsDir, '.running')
let isRunning = false
try {
  await access(lockPath)
  isRunning = true
} catch { /* no lock */ }

return { tickets, isRunning }
```

**`POST /api/projects/:id/tickets/run`** — check lockfile before spawning:

```typescript
const lockPath = join(dir, 'logs', '.running')
try {
  await access(lockPath)
  return reply.code(409).send({ error: 'A run is already in progress' })
} catch { /* no lock, proceed */ }
```

**`DELETE /api/projects/:id/tickets/run-lock`** — force unlock endpoint:

```typescript
app.delete('/api/projects/:id/tickets/run-lock', async (req, reply) => {
  const { id } = req.params as { id: string }
  const project = await getDb().collection('projects').findOne({ id })
  if (!project) return reply.code(404).send({ error: 'Project not found' })

  const dir = (project.workingDirectory ?? project.directory) as string
  const lockPath = join(dir, 'logs', '.running')
  try {
    await unlink(lockPath)
    return { ok: true }
  } catch {
    return reply.code(404).send({ error: 'No lock file found' })
  }
})
```

### 3. UI changes (`packages/app/src/components/project-settings.tsx`)

**Buttons disabled state** — use `isRunning` from the queue response, not just `isPending`:

```typescript
const isRunning = ticketQueue?.isRunning ?? false

// Both Run Next and Run All buttons:
disabled={isRunning || runTicketsMutation.isPending || !hasPending}
```

Show button label as `'Running...'` when `isRunning`.

**Force unlock** — below the run buttons, when `isRunning`, show:

```
⚠ Run in progress  [Force Unlock]
```

"Force Unlock" calls `DELETE /api/projects/:id/tickets/run-lock`, then refetches the queue. No confirmation dialog needed.

**Fix `hasRun`** — change line 491 from:

```typescript
const hasRun = phase !== null
```

to:

```typescript
const hasRun = phase !== null || ticket.completed
```

This ensures completed tickets (with no status JSON) route to the progress view instead of the editor.

**Restore separate progress button** — remove the `if (hasRun)` branch from the row `onClick`. Row click always opens the editor. Add an explicit progress icon button (only rendered when `hasRun`) that opens the progress modal:

```tsx
<tr
  key={ticket.ticketId}
  className="..."
  onClick={() => setEditingTicketFilename(ticket.filename)}
>
  ...
  <td className="py-1.5">
    <div className="flex items-center gap-2">
      <span className={`... ${badgeColor}`}>
        <span className={`... ${dotColor}`} />
        {badgeText}
      </span>
      {hasRun && (
        <button
          onClick={(e) => {
            e.stopPropagation()
            setProgressTicketId(ticket.ticketId)
          }}
          className="text-gray-500 hover:text-gray-300"
          title="View run logs"
        >
          {/* use an appropriate icon — e.g. a small terminal/log icon */}
        </button>
      )}
    </div>
  </td>
</tr>
```

Use a simple icon that reads clearly as "view logs" — a terminal icon, scroll, or document with lines. Keep it small (16px) and low-contrast until hovered.

---

## Doc Changes

When done, make an intentional decision about each:

**PRODUCT.md** — note that concurrent runs are now prevented and a force unlock is available.

**PRODUCT_ZOOMED.md** — update the ticket run state machine: add "running" as a global state (lockfile-based), describe the force unlock escape hatch.

**ENGINEERING.md** — update run-tickets.sh description to note the lockfile mechanism.

**ENGINEERING_ZOOMED.md** — document the lockfile path (`logs/.running`), the API endpoints for lock checking and force unlock, and that `hasRun` includes `ticket.completed` to handle pre-T-043 tickets.

## QA Flows

- Clicking "Run Next" shows the buttons as disabled and "Running..." until the run completes
- With a fake `logs/.running` file present, the Run Next and Run All buttons are disabled on page load, and the Force Unlock button is visible
- Clicking Force Unlock removes the lock and re-enables the buttons
- Clicking a completed (Done) ticket row opens the ticket editor
- The progress icon is visible on Done/Failed/Coding/Testing tickets; clicking it opens the log viewer
- Clicking a Pending ticket row (no progress icon) opens the ticket editor

## Changes

<!-- Required: fill this in before closing the ticket -->
