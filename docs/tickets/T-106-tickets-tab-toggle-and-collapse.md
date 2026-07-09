# T-106: Tickets tab — Queue/Backlog toggle and collapsed completed history

## Goal
The Tickets tab stacks the Ticket Queue and the Backlog vertically, and the queue leads with 100+ immutable ✅ rows — so the pending tickets and the entire Backlog section live below a long scroll. Replace the stacked layout with a segmented toggle at the top of the tab (one list visible at a time) and collapse completed queue rows behind an expander. Layout only: the move controls (Backlog/Promote), the move endpoint, and all T-104 server behavior already exist and are untouched.

## Design

- **Toggle**: a segmented control directly below the Run controls: `Queue (N) | Backlog (M)`. N = **pending** queue rows (plain lines — the number that means "work scheduled"; total row count would just count history), M = backlog rows. The counts are the move-action feedback: demoting a ticket flips the numbers even though the row leaves the visible list.
- **Run controls stay above the toggle**, visible in both views, enablement unchanged (derived from queue `pending` only — a non-empty backlog must never light them up, same T-104 invariant).
- **Collapse rule**: only `completed` (✅) rows collapse. ❌ failed rows stay visible — they are the "something needs attention" signal. Pending and running rows always visible.
- View state (which segment, expanded/collapsed) is ephemeral `useState` defaulting to Queue/collapsed, mirroring the existing `settingsTab` pattern in the same component. No persistence.

## Work

All in `packages/app/src/components/project-settings.tsx`, inside the `settingsTab === 'tickets'` block (~lines 495–702). No API changes — `ticketQueue` already carries `tickets`, `backlog`, and `isRunning`.

### 1. Segmented toggle
- Add the `Queue (N) | Backlog (M)` control between the Run controls block and the lists. Style it like the existing settings-tab strip in this file rather than inventing a new treatment.
- Render exactly one of the two existing sections based on the selection; the section `<label>` headings ("Ticket Queue" / "Backlog") become redundant with the toggle — drop them.
- The Backlog section's contents (rows, Promote button, "No parked tickets" empty state) are otherwise unchanged.

### 2. Collapse completed queue rows
- In the Queue view, render an expander row above the table body when at least one ✅ row exists: collapsed `▸ N completed`, expanded `▾ N completed`. Clicking toggles; expanded rows render exactly as today (including the run-log button), in their original order, above the non-completed rows.
- Non-completed rows (pending, running, ❌ failed) always render.
- Empty states: no rows at all → existing "No tickets in queue"; only completed rows (all collapsed) → the expander plus a "No pending tickets" line so the view isn't a lone expander.
- A running ticket flips to ✅ when the runner rewrites queue.txt; on the next poll it folds into the collapsed group and the expander count ticks up. That's expected — no special handling.

### 3. Verify both widths
This tab is used heavily on mobile (T-095). Per STANDARDS.md visual review: verify the toggle and expander at ~375px and desktop — segments and the expander row need comfortable tap targets (the codebase uses ~44px hit areas elsewhere in this table).

### Tests
No new unit tests required: this is layout/presentation state over data that is already fetched, and STANDARDS.md says not to unit test layout. The QA flows below are the verification. Don't extract a hook for two `useState`s.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

Update these files when your ticket changes how something works — a state machine, a business rule, data shape, or a non-obvious constraint. The test: would someone reading the docs now have an accurate mental model of what you just built? If not, fix it.

If nothing needed updating, say why. (PRODUCT_ZOOMED.md's `## Ticket Queue vs Backlog (T-104)` section describes the Backlog as "rendered below the Ticket Queue" — update it to the toggle layout.)

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement.
     Do not write test files, test utilities, or test infrastructure based on this section.
     These flows will be verified by a separate gstack QA agent after your implementation is complete. -->

- The Tickets tab opens on the Queue view with a `Queue (N) | Backlog (M)` toggle under the Run buttons; completed tickets are hidden behind a "N completed" expander and pending tickets are visible without scrolling.
- Clicking the expander reveals the completed rows (with their run-log buttons); clicking again re-collapses.
- Switching to Backlog shows the parked tickets with their Promote buttons; the Queue list is not shown. Switching back restores the queue.
- Clicking Backlog on a pending queue ticket: the row leaves the queue and the toggle counts update (Queue down one, Backlog up one). Promoting it from the Backlog view reverses both.
- Run Next / Run All remain visible and correctly enabled/disabled in both views; a backlog-only project keeps them disabled.
- On a phone-width viewport (~375px), the toggle and expander are comfortably tappable and nothing overflows.

## Changes

**Code** — all in `packages/app/src/components/project-settings.tsx`. Added two `useState`s (`ticketList`, `showCompletedTickets`), four derived values off the existing `ticketQueue` query (`completedTickets`, `unfinishedTickets`, `pendingTicketCount`, `backlogTicketCount`), and a `renderQueueRow` helper so completed and unfinished rows render as two groups from one row definition. The `Queue (N) | Backlog (M)` toggle renders exactly one list; the section `<label>` headings were dropped as redundant. The Run controls' `hasPending` IIFE became the shared `pendingTicketCount`, which the toggle also reads — the T-104 enablement invariant is unchanged, just spelled once. No API change, no new tests (layout/presentation state over already-fetched data, per STANDARDS.md).

**PRODUCT.md** — updated. The `What's Built` T-104 sentence described the two lists as if both were on screen at once; it now names the toggle, the pending-based count, and the completed fold.

**PRODUCT_ZOOMED.md** — updated. Added a `### Tickets tab layout (T-106)` subsection to `## Ticket Queue vs Backlog (T-104)` covering the toggle, why N counts pending, why only ✅ collapses, the running→✅ fold-in, and the ephemeral view state.

**ENGINEERING.md** — no change. This ticket added no subsystem, data flow, or pattern; that file's T-104 paragraph is about the runner's structural safety property, which is untouched. Tab layout sits below this file's altitude.

**ENGINEERING_ZOOMED.md** — updated. Extended sharp edge #1 (`pending` is not `!completed`): the toggle's `Queue (N)` is a third consumer of that predicate, and the same asymmetry is why the fold hides ✅ but not ❌.
