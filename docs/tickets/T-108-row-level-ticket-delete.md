# T-108: Row-level ticket delete + run-lock guard on the delete endpoint

## Goal

Deleting a ticket currently requires opening it in the editor modal and using the Delete button in its footer. Add a Delete action directly on ticket rows so a ticket can be removed without opening it — and, while in there, close a real race: the delete endpoint rewrites `queue.txt` with **no run-lock guard**, unlike the move endpoint (T-104), so a delete during a ticket run can race the runner's own `queue.txt` rewrite in `mark_complete`/`mark_failed` (and can even unlink the ticket file the runner is currently executing).

Scope decisions (Neal):
- Row-level Delete appears on **pending queue rows and backlog rows only**. Completed ✅/❌ rows keep delete exclusively via the editor modal — deleting a completed ticket erases its run-history line (existing, deliberate endpoint behavior), and that should not be one accidental tap away on a history row.
- Confirmation stays `window.confirm`, matching the editor modal's existing guard — consistent, and middle-ground between the no-confirm thread delete (T-031) and the full project-delete modal (T-032).

## Work

### 1. API — run-lock guard on the delete handler (`packages/api/src/routes/server.ts`, ~line 572)

`DELETE /api/projects/:id/tickets/:filename` gains the same guard the move endpoint has: if the lockfile `logs/.running` exists, respond 409 **before** touching anything (no unlink, no list rewrite). Mirror the move handler's check and error shape exactly. Everything else is unchanged — in particular, deleting a ✅/❌ ticket (via the editor modal) still removes the file and every list line for it, per the existing `removeTicket` semantics ("the file is gone, so its history is meaningless").

### 2. UI — row Delete actions (`packages/app/src/components/project-settings.tsx`)

- Add a "Delete" action on each **pending** queue row (beside the existing "Backlog" button) and each backlog row (beside "Promote"). Ghost/text styling matching those buttons (FRONTEND.md: these are low-emphasis row actions, not primary). `stopPropagation` on click — rows open the editor modal.
- On click: `window.confirm` naming the filename (same wording as the editor modal's guard); on OK, run a delete mutation.
- Mutation: reuse `projectsApi.ticketDelete`. Follow the move mutation's pattern exactly — per-row pending label ("Deleting..."), disabled while `isRunning` or while another delete/move is in flight, invalidate `['ticketQueue', projectId]` on success, surface an error inline the way the move actions do. Note the existing editor-modal delete mutation keys off `editingTicketFilename` — the row mutation must take the filename as its variable instead (the modal isn't open); reuse/refactor rather than duplicating, if clean.
- The **editor modal's** Delete button: disable it while `isRunning` (title/tooltip saying a run is in progress), mirroring the new server-side 409 the same way the move buttons mirror theirs.
- Completed ✅/❌ rows get **no** row action — deliberate, see Goal.

### 3. Tests (`packages/api/src/routes/server.test.ts` or alongside the existing delete/move coverage)

- Delete with lockfile present → 409; the ticket file still exists and both list files are byte-identical.
- Delete without lock → file unlinked and the plain line removed from whichever list held it (queue and backlog cases).
- Delete of a ✅-marked ticket without lock still succeeds (modal path preserved) — file and history line both gone.
- Follow the existing test pattern for these handlers (temp-dir fixtures, no live spawn).

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

Update these files when your ticket changes how something works — a state machine, a business rule, data shape, or a non-obvious constraint. The test: would someone reading the docs now have an accurate mental model of what you just built? If not, fix it.

If nothing needed updating, say why. (Known statements to check: wherever the docs describe the run-lock 409 as a *move*-endpoint guard (T-104 sections), it now protects delete too; and the tickets-tab row-action descriptions (Backlog/Promote) gain Delete. Also record the asymmetry as a rule: pending/backlog rows delete in place, completed history deletes only through the editor modal.)

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement.
     Do not write test files, test utilities, or test infrastructure based on this section.
     These flows will be verified by a separate gstack QA agent after your implementation is complete. -->

- A pending queue row shows a Delete action; clicking it asks for confirmation, and on OK the row disappears from the queue and the `Queue (N)` count decrements.
- A backlog row shows the same Delete action; on confirm it disappears and `Backlog (M)` decrements.
- Cancelling the confirmation leaves the ticket untouched.
- Completed rows (inside the "N completed" expander) show no Delete action; opening one in the editor modal still offers Delete, which works.
- While a ticket run is in progress, the row Delete actions and the editor modal's Delete button are disabled.

## Changes

**API.** `DELETE /api/projects/:id/tickets/:filename` now checks `logs/.running` and returns
409 `{ error: 'Ticket run in progress' }` before it unlinks the file or rewrites either list —
the move endpoint's guard, byte-for-byte. Nothing else about the handler changed; a ✅/❌
ticket deleted through the editor modal still loses its file and every list line for it.

**UI.** `ticketDeleteMutation` now takes the filename as a mutation *variable* instead of
reading `editingTicketFilename`, so the editor modal's footer button and the new row actions
share one mutation. Pending queue rows (beside Backlog) and backlog rows (beside Promote) each
render a ghost Delete that `stopPropagation`s, confirms via `window.confirm` naming the
filename, and shows "Deleting..." on the row being deleted. A single `rowActionsDisabled` flag
(`isRunning || move.isPending || delete.isPending`) now gates Backlog, Promote, and both
Deletes, so no two list-rewriting requests overlap. The modal's Delete is additionally disabled
while `isRunning`, with a "Ticket run in progress" tooltip. Completed rows get no row action.

**Tests.** Four HTTP-level tests in `server.test.ts` (real Fastify + real Mongo + real temp-dir
files, `DIALOCUS_PROJECTS_ROOT` pointing at the fixture, no spawn): 409-while-locked leaves the
file and both lists byte-identical; unlocked delete of a pending queue ticket and of a backlog
ticket each unlink the file and drop only that list's line; unlocked delete of a ✅ ticket
removes the file and its history line.

**Docs.** PRODUCT.md, PRODUCT_ZOOMED.md, ENGINEERING.md, ENGINEERING_ZOOMED.md all described
the run-lock 409 as a *move*-endpoint property (T-104) and the row actions as Backlog/Promote
only. Each now states that delete carries the same guard, and records the asymmetry as a rule:
pending/backlog rows delete in place, completed history deletes only through the editor modal.

**Deviation from the ticket.** The ticket says to "surface an error inline the way the move
actions do." The move actions do **not** surface errors inline — nothing in the Tickets tab
does; only the dev-server start/stop buttons have an `isError` branch. Rather than invent an
error UI for delete that move lacks (or retrofit move, which is out of scope), the delete
mutation invalidates the queue query in `onSettled` — including on failure. A 409 can only mean
a run started since the last render, so the refetch flips `isRunning` and the actions disable
themselves, which is the honest feedback for that state. Worth a follow-up ticket if Neal wants
real inline errors on both.
