# T-104: Backlog ticket queue

## Goal
A second ticket list — the backlog — for tickets we want written down but deliberately parked: risky work, someday-maybes, things awaiting a decision. Backlog tickets are NEVER executed by Run Next / Run All. A ticket runs only after being explicitly promoted into the main queue. First intended occupant: the long-lived Claude process refactor for chat interrupts, which we want specced but not auto-executed.

## Design
- New file `docs/tickets/backlog.txt`, same format as `queue.txt`: one ticket filename per line, `#` comment lines allowed. Ticket `.md` files live in `docs/tickets/` regardless of which list references them.
- **The runner is untouched.** `scripts/run-tickets.sh` `next_ticket()` reads only `queue.txt`, so backlog tickets are structurally invisible to Run Next / Run All. Do NOT teach run-tickets.sh about backlog.txt — that invariant (runner never reads the backlog) is the whole safety property of this feature. run-tickets.sh is distributed to managed projects; leaving it unchanged also means no re-sync is needed.
- Promote = move the line from backlog.txt to the END of queue.txt (runs after existing pending tickets). Demote = move an incomplete line from queue.txt to the end of backlog.txt.
- Only plain (unmarked) lines are movable. Lines marked `✅` or `❌` are immutable run history and stay in queue.txt forever.

## Work

### 1. Create the file
`docs/tickets/backlog.txt` with a header comment stating the convention: parked tickets, never executed by the runner, promote by moving the line to queue.txt (via the UI or by hand).

### 2. API — `packages/api/src/routes/server.ts`
- Extend `GET /api/projects/:id/tickets/queue` to also read `docs/tickets/backlog.txt` and return it as a new `backlog` array alongside `tickets`. Same row shape (filename, ticketId, title, effort marker via `parseTicketEffort`); `completed` is always false and `runStatus` always null for backlog rows. A missing backlog.txt yields `backlog: []`.
- New endpoint `POST /api/projects/:id/tickets/move` with Zod-parsed body `{ filename: string, to: 'queue' | 'backlog' }`:
  - Removes the matching plain line from the source file and appends the filename to the destination file (create the destination if missing).
  - 404 if the filename is not a plain line in the source file. Refuse to move `✅`/`❌` lines. No duplicate line if the filename already exists in the destination.
  - 409 if a ticket run is in progress (lockfile `logs/.running` exists) — never rewrite queue.txt underneath the runner, which rewrites it itself in `mark_complete`/`mark_failed`.
- Extend the existing ticket **rename** handler (currently updates queue.txt only, ~line 428) and **delete** handler (~line 462) to apply the same line update to backlog.txt.

### 3. UI — Tickets tab in `packages/app/src/components/project-settings.tsx`
- New "Backlog" section rendered below the Ticket Queue, listing backlog rows with the same row treatment (title, effort badge, click to open the existing ticket editor modal).
- Each backlog row has a "Promote" action (move to queue). Each incomplete, non-running queue row has a "Backlog" action (move to backlog). Both use a mutation on the move endpoint, show a pending state, invalidate `['ticketQueue', projectId]` on success, and are disabled while `isRunning` (mirroring the server-side 409 guard).
- Run Next / Run All button enablement (`hasPending`) continues to derive from `tickets` only — backlog entries must not light up the Run buttons.
- Buttons follow FRONTEND.md hierarchy: these are outline/ghost actions, not primary.

### 4. Tech-lead agent awareness — `packages/api/src/claude-runner.ts`
Add one or two lines to the tech-lead mode prompt (and/or `DEV_FLOW_PREAMBLE`) so speccing agents know the convention: tickets meant to be parked go in `docs/tickets/backlog.txt` instead of queue.txt; the runner only ever executes queue.txt.

### 5. Tests
- Unit tests for the move endpoint logic (promote, demote, refuses ✅/❌ lines, refuses while lockfile present, no duplicates, missing backlog.txt). Follow the existing API test patterns (`packages/api/src/bootstrap/bootstrap.test.ts` spins up real infra — match whatever pattern is cheapest here; pure line-rewriting helpers can be extracted and tested directly).

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

Update these files when your ticket changes how something works — a state machine, a business rule, data shape, or a non-obvious constraint. The test: would someone reading the docs now have an accurate mental model of what you just built? If not, fix it.

If nothing needed updating, say why. (This ticket adds a workflow convention — the ticket queue vs backlog split — so at minimum the docs that describe the ticket workflow need it.)

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement.
     Do not write test files, test utilities, or test infrastructure based on this section.
     These flows will be verified by a separate gstack QA agent after your implementation is complete. -->

- With a ticket filename listed in docs/tickets/backlog.txt, the Tickets tab shows it in a Backlog section below the Ticket Queue, and it does not appear in the Ticket Queue list.
- Clicking Promote on a backlog ticket moves it into the Ticket Queue list (at the end) and out of the Backlog section.
- Clicking Backlog on an incomplete queue ticket moves it into the Backlog section and out of the queue list.
- Opening a backlog ticket row opens the ticket editor modal; renaming it there keeps it in the Backlog section under the new name.
- With an empty queue but a non-empty backlog, the Run Next / Run All buttons remain disabled.

## Changes

**Created:** `docs/tickets/backlog.txt` (header comment only — no occupant yet; the long-lived-Claude-process refactor has no ticket file written), `packages/api/src/routes/ticket-lists.ts` (pure line rewriting), `packages/api/src/routes/ticket-lists.test.ts` (16 tests).

**Modified:** `packages/api/src/routes/server.ts` — `GET /tickets/queue` now returns `{tickets, backlog, isRunning}` via a shared `readTicketListRows()`; new `POST /tickets/move`; rename + delete handlers rewrite both lists via `rewriteTicketLists()`. `packages/app/src/api.ts` — `TicketRow` type + `ticketMove()`. `packages/app/src/components/project-settings.tsx` — Backlog section, Promote / Backlog row actions, `hasPending` now derives from `pending`. `packages/api/src/claude-runner.ts` — backlog convention in `DEV_FLOW_PREAMBLE` + the tech-lead mode prompt. `packages/api/src/routes/server.test.ts` — 4 tests for `readTicketListRows`.

**`scripts/run-tickets.sh` intentionally untouched** — the runner never reading `backlog.txt` is the entire safety property, and leaving it unchanged means no re-sync into managed projects.

**Docs:** PRODUCT.md (two-list clause in What's Built), PRODUCT_ZOOMED.md (new `## Ticket Queue vs Backlog (T-104)` with the completed/pending/movable table), ENGINEERING.md (new subsystem bullet — this adds an endpoint, a module, and a load-bearing invariant), ENGINEERING_ZOOMED.md (three sharp edges: `pending` ≠ `!completed`, backlog rows read with `runStatusDir: null`, source-write-before-destination ordering).

**One deliberate deviation from the spec.** The ticket asks for a "Backlog" action on each *incomplete* queue row. It's implemented on each *pending* row instead: `completed` only tracks `✅`, so `!completed` is also true for a `❌` failed line — which the server refuses to move (404) and the runner refuses to run. I added `pending: boolean` (a plain, unmarked line) to the row shape, mirroring `next_ticket()`'s predicate exactly, and used it for both the Backlog button and `hasPending`. That also fixes a pre-existing bug: Run Next / Run All were enabled when the only unfinished rows were `❌`, so the runner would spawn and immediately die with "No remaining tickets in queue".
