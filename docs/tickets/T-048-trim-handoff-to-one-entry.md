# T-048: Trim handoff context to one entry

## Goal
Cut the handoff context included in every ticket prompt from 5 entries to 1. Five entries is ~250 lines of mostly redundant context (summaries and file lists recoverable from git log), and most of that is not relevant to the current ticket. One entry is enough to preserve ticket-to-ticket continuity (gotchas, half-finished work) without bloating every prompt.

## Work
In `scripts/run-tickets.sh`, update `trim_handoff` to return only the most recent 1 entry instead of the most recent 5.

Concretely:
- Line 54 comment: `# Return only the last 5 entries from HANDOFF.md` → `# Return only the most recent entry from HANDOFF.md`
- Line 55 comment: `# If 5 or fewer entries, return the whole file` → `# If only one entry exists, return the whole file`
- Line 66: `if [ "$count" -le 5 ]; then` → `if [ "$count" -le 1 ]; then`
- Line 73 comment: `# We keep the first 5 entries (most recent, since they're prepended)` → `# We keep the first entry (most recent, since they're prepended)`
- Line 74: `sed -n '6p'` → `sed -n '2p'` (the byte offset of the 2nd `## T-` header is where the first entry ends)

No other changes — the handoff entry format itself stays the same; only the window shrinks.

---

## Doc Changes

**PRODUCT.md** — no change (this is an internal runner detail, not a product-facing concept).

**PRODUCT_ZOOMED.md** — no change, same reason.

**ENGINEERING.md** — update any mention of "last 5 handoff entries" to "most recent handoff entry" if the ticket-runner subsystem section describes the window.

**ENGINEERING_ZOOMED.md** — same: update the prompt-assembly description if it quotes the 5-entry figure.

If those docs don't mention the number 5 specifically, no change is needed beyond a read-through to confirm.

## QA Flows

N/A — script-only change, no browser-verifiable behavior. Verification is: run a ticket, confirm the assembled prompt (visible in `/tmp/ticket-prompt-<ID>.md`) contains exactly one `## T-` handoff section.

## Changes

<!-- Required: fill this in before closing the ticket -->
