# T-047: Remove defensive lockfile check from run-tickets.sh

## Goal

Fix a critical bug introduced by T-046: every API-triggered ticket run exits in milliseconds and leaves a stuck lockfile, so no runs actually execute.

T-046 moved lockfile creation from the bash script into the API (so the first UI refetch would see `isRunning: true` without a race). But it kept a defensive `if [ -f "$LOCK_FILE" ]; then exit 1; fi` check at the top of `scripts/run-tickets.sh`. Since the API now creates the lockfile *before* spawning, the script always sees it on startup and immediately exits. The `trap` that cleans up the lockfile is declared *after* the check, so it never gets armed and the lockfile is never removed.

Result: every run clicks die instantly, leave a stale `logs/.running`, and the UI shows "Run in progress" forever until the user clicks Force Unlock.

## Work

### 1. Remove the defensive check from `scripts/run-tickets.sh`

In `/Users/neal/workspace/dialocus/scripts/run-tickets.sh`, delete the block at the top (currently around lines 15–20):

```bash
# Defensive guard — the API creates the lockfile before spawning, so this
# is only reachable if the script is run directly outside the API.
if [ -f "$LOCK_FILE" ]; then
  echo "ERROR: run already in progress (delete logs/.running to force unlock)" >&2
  exit 1
fi
```

Keep the `LOCK_FILE="$LOG_DIR/.running"` assignment and the `trap 'rm -f "$LOCK_FILE"' EXIT` line. The trap is the only lockfile logic the script needs — the API is now the sole gatekeeper.

### 2. That's it

The script is distributed to managed projects at runtime by the API (per T-046), so this one file change propagates automatically on the next run.

No API changes needed. No UI changes needed.

---

## Doc Changes

**PRODUCT.md** — no change.

**PRODUCT_ZOOMED.md** — no change (lockfile ownership was already documented as API-owned in T-046).

**ENGINEERING.md** — no change.

**ENGINEERING_ZOOMED.md** — if the T-046 entry mentions a "defensive guard" in the script, remove that mention. The script's only lockfile responsibility is cleanup via `trap`.

## QA Flows

- After this ticket, clicking Run Next on any managed project starts a real run: within ~3 seconds a ticket transitions from Pending to Coding (1), and the `logs/<ticketId>-coding-1.log` file begins filling
- The lockfile at `logs/.running` is created on run start and deleted when the run finishes (success or failure)
- Force Unlock still works if a run dies unexpectedly (e.g. machine restart)

## Changes

The defensive lockfile check was already absent from `scripts/run-tickets.sh` — T-046 appears to have been committed with the correct final state (no `if [ -f "$LOCK_FILE" ]; then exit 1; fi` block). The script already has only the `trap 'rm -f "$LOCK_FILE"' EXIT` line for lockfile cleanup. No code changes required.
