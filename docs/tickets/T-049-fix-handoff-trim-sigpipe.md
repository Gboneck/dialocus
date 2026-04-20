# T-049: Fix SIGPIPE in trim_handoff that kills every ticket run

## Goal

Every API-triggered ticket run dies silently on startup. Root cause: the `trim_handoff` function in `scripts/run-tickets.sh` pipes a large variable into `head -n N` where N is small, which makes `head` close the pipe early, `echo` gets SIGPIPE, and `set -euo pipefail` exits the script before a single agent is spawned.

The bug became guaranteed after T-048 reduced the trim count to "most recent entry only" — with a tiny N, `head` always closes before `echo` drains. Any managed project with a HANDOFF.md larger than the pipe buffer (~64KB on macOS) hits this. Pactful's HANDOFF.md is 98KB, so it fails 100% of the time.

Reproduction (confirmed in pactful):
```
$ bash scripts/run-tickets.sh
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
Running: T-086 — passes ticket icon
━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━
scripts/run-tickets.sh: line 69: echo: write error: Broken pipe
# script exits, no logs, no lockfile cleanup via API's path
```

## Work

### Fix `scripts/run-tickets.sh`

In `trim_handoff` (around lines 56–72), replace the two `echo "$content" | <cmd>` pipelines with forms that don't leak SIGPIPE up through `pipefail`.

Current (buggy):
```bash
local content
content="$(cat "$file")"

local count
count="$(echo "$content" | grep -c '^## T-' || true)"

if [ "$count" -le 1 ]; then
  cat "$file"
  return 0
fi

local line_num
line_num="$(echo "$content" | grep -n '^## T-' | sed -n '2p' | cut -d: -f1)"
if [ -n "$line_num" ]; then
  echo "$content" | head -n "$((line_num - 1))"
else
  cat "$file"
fi
```

Replace with:
```bash
local count
count="$(grep -c '^## T-' "$file" || true)"

if [ "$count" -le 1 ]; then
  cat "$file"
  return 0
fi

local line_num
line_num="$(grep -n '^## T-' "$file" | sed -n '2p' | cut -d: -f1)"
if [ -n "$line_num" ]; then
  head -n "$((line_num - 1))" "$file"
else
  cat "$file"
fi
```

Rationale: reading directly from `"$file"` removes the need to hold the entire HANDOFF.md in a shell variable and removes the `echo ... | head` pipeline that triggers SIGPIPE. `grep`/`head` reading from a real file never causes pipefail to trip.

Do not touch `set -euo pipefail` — keep the strict mode; fix the offending pipeline shape instead.

### That's it

Per T-046, dialocus distributes `scripts/run-tickets.sh` to managed projects at runtime before every spawn, so this one file fix propagates automatically on the next Run click. No API, UI, or managed-project changes needed.

**Execution note:** the orchestrator script is currently broken in this same way in dialocus itself, so this ticket cannot be executed by the run-tickets loop. Apply the one-file edit manually (or via the chat agent), then ticket-based runs will work again.

---

## Doc Changes

**PRODUCT.md** — no change.

**PRODUCT_ZOOMED.md** — no change.

**ENGINEERING.md** — no change.

**ENGINEERING_ZOOMED.md** — if there is a note about `trim_handoff`, add one line: reads HANDOFF.md directly (not via an `echo $var | head` pipe) to avoid SIGPIPE under `set -o pipefail`.

## QA Flows

- Clicking Run Next on pactful starts a real run: within a few seconds the active ticket transitions Pending → Coding (1), and `logs/<ticketId>-coding-1.log` begins filling.
- Clicking Run Next on a project whose HANDOFF.md has only one entry still works (the `count -le 1` branch returns the whole file unchanged).
- Clicking Run Next on a project with no HANDOFF.md still works (early `[ -f "$file" ] || return 0`).
- The UI's `isRunning` flag flips to true immediately (API created the lockfile) and flips back when the run ends.

## Changes

<!-- Required: fill this in before closing the ticket -->
