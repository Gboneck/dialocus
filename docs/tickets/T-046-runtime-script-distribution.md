# T-046: Dialocus owns run-tickets.sh, distributes at runtime

## Goal

Stop the drift problem where `scripts/run-tickets.sh` gets updated in dialocus but not in managed projects (peerwise, quickcam, pactful, studio), causing bugs like the T-044 lockfile being absent in every managed project and `isRunning` never being true.

Make dialocus the single owner of the script. Managed projects don't commit it — dialocus writes the canonical version into each project's `scripts/run-tickets.sh` at runtime, just before spawning the process.

This also fixes the remaining T-044 bugs (race condition + polling interval) that cause a multi-second blind window when a run starts.

## Work

### 1. Untrack `scripts/run-tickets.sh` in managed projects

In each of these repos:
- `/Users/neal/workspace/peerwise`
- `/Users/neal/workspace/quickcam`
- `/Users/neal/workspace/pactful`
- `/Users/neal/workspace/studio`

Run:
```bash
git rm --cached scripts/run-tickets.sh
echo "scripts/run-tickets.sh" >> .gitignore
git add .gitignore
git commit -m "stop tracking run-tickets.sh (owned by dialocus)"
```

Check each project's `.gitignore` first — if the entry is already there, just do the `git rm --cached`.

Do NOT delete the file on disk — it'll be overwritten by dialocus on next run. The `git rm --cached` only removes it from git tracking.

Do NOT do this in dialocus itself. Dialocus keeps the canonical tracked copy.

### 2. API writes canonical script before spawning

In `packages/api/src/routes/server.ts`, the `POST /api/projects/:id/tickets/run` handler currently spawns the project's existing `scripts/run-tickets.sh`. Change it to:

1. Read the canonical script from dialocus's own repo (the repo running the API)
2. Write it to `<projectDir>/scripts/run-tickets.sh` (creating `scripts/` if needed)
3. Create the lockfile (see section 3)
4. Spawn

To resolve dialocus's repo root: the API runs from the dialocus repo. Use `process.cwd()` if the server is launched from the repo root (check how it's launched — `npm run dev` scripts, package.json). If that's unreliable, compute from `import.meta.url`: walk up from the API source file until you find a `package.json` with name `"dialocus"` or a `scripts/run-tickets.sh` sibling.

Skip the copy if source and destination paths are the same (dialocus managing itself).

### 3. Fix race condition: API creates the lockfile

Currently the bash script creates `logs/.running` on startup. That leaves a ~1-2 second gap where the API has returned `{ok: true}` but the script hasn't yet created the lock. The UI's immediate post-mutation refetch sees `isRunning: false` and re-enables the buttons.

Fix: move lockfile creation into the API, before spawning:

```typescript
const lockPath = join(dir, 'logs', '.running')

// Existing check for already-running (unchanged)
try {
  await access(lockPath)
  return reply.code(409).send({ error: 'A run is already in progress' })
} catch { /* no lock, proceed */ }

// Create lock BEFORE spawning so the first refetch sees it
await mkdir(join(dir, 'logs'), { recursive: true })
await writeFile(lockPath, '')

try {
  const child = spawn('bash', args, { cwd: dir, stdio: 'ignore', detached: true })
  child.unref()
  return { ok: true }
} catch (err) {
  // Spawn failed — clean up lock so we don't leave it stuck
  await unlink(lockPath).catch(() => {})
  throw err
}
```

Update `scripts/run-tickets.sh` to match: the existing `if [ -f "$LOCK_FILE" ]; then ... exit 1` check becomes a no-op (the API already gated it), but keep it as a defensive guard. Remove the `touch "$LOCK_FILE"` line since the API already created it. Keep the `trap 'rm -f "$LOCK_FILE"' EXIT` so the script still cleans up on any exit path.

### 4. Fix polling: include `isRunning` in the refetch interval

In `packages/app/src/components/project-settings.tsx`, the ticket queue refetch interval currently only drops to 2s when a ticket has an active phase. That means a brand-new run (lockfile exists, no status JSON yet) stays on the 5s interval — a full extra blind window.

Change:
```typescript
refetchInterval: (query) => {
  const data = query.state.data as TicketQueueData | undefined
  return data?.tickets.some(
    (t) => t.runStatus?.phase && !['done', 'failed'].includes(t.runStatus.phase)
  ) ? 2000 : 5000
},
```

to:
```typescript
refetchInterval: (query) => {
  const data = query.state.data as TicketQueueData | undefined
  const hasActivePhase = data?.tickets.some(
    (t) => t.runStatus?.phase && !['done', 'failed'].includes(t.runStatus.phase)
  )
  return data?.isRunning || hasActivePhase ? 2000 : 5000
},
```

---

## Doc Changes

**PRODUCT.md** — note that `run-tickets.sh` is now owned by dialocus and distributed at runtime; managed projects don't track it.

**PRODUCT_ZOOMED.md** — document the new runtime distribution model for `run-tickets.sh`. Update the sync section to note that System A (sync button) covers CLAUDE.md/FRONTEND.md/STANDARDS.md/TEST_SETUP_INSTRUCTIONS.md, while `run-tickets.sh` is distributed separately on every ticket run.

**ENGINEERING.md** — update run-tickets section to reflect that the script is copied from dialocus to the project before each run. Note that the API (not the script) creates the lockfile.

**ENGINEERING_ZOOMED.md** — document:
- How dialocus locates its canonical script path (whatever mechanism the implementer chose)
- That the lockfile is created by the API *before* spawning, and deleted by the bash script's EXIT trap
- The `.gitignore` convention for managed projects

## QA Flows

- Running a ticket in a managed project (e.g. peerwise) results in the buttons being disabled within ~1 second of clicking Run, staying disabled for the duration, and re-enabling when the run completes
- Running a ticket shows the active ticket transitioning from Pending → Coding (N) within ~3 seconds of clicking Run
- After a ticket run, checking the managed project's git status should show `scripts/run-tickets.sh` as untracked-but-ignored (i.e. not in `git status` output), not as modified
- If the API fails to spawn the script, no stuck lockfile is left behind (Run can be retried)

## Changes

- `packages/api/src/routes/server.ts` — added `dialocusRoot()` (resolves via `import.meta.url`); `POST /tickets/run` copies canonical script, creates lockfile before spawn, cleans up on spawn error
- `scripts/run-tickets.sh` — removed `touch "$LOCK_FILE"`; kept defensive check and `trap`
- `packages/app/src/components/project-settings.tsx` — `refetchInterval` uses `isRunning || hasActivePhase`
- `PRODUCT.md`, `PRODUCT_ZOOMED.md`, `ENGINEERING.md`, `ENGINEERING_ZOOMED.md` — documented distribution model and lockfile ownership
- peerwise, quickcam, pactful, studio `.gitignore` — added `scripts/run-tickets.sh`; `git rm --cached` to untrack
