# T-109: Set per-ticket model and effort from the ticket table

## Goal

T-107/T-102 gave every ticket per-run model and effort overrides via marker lines in the ticket file, but setting them means opening each ticket in the editor and hand-typing the line. The point of the feature (Neal): triage the pending list from the table — pin Fable on complex architecture tickets, a smaller model on rote ones — in a couple of taps per row. This ticket adds inline row controls that read and write those marker lines. Effort gets the same treatment (decision: Neal) — you triage by complexity either way, so model and effort are set from the same place.

The ticket-file markers remain the single source of truth: the row controls just rewrite the marker line, so nothing about the runner, the resolution chain (marker → project → global), or the env-var handoff changes.

⚠️ Meta-hazard, same as T-102/T-107: the runner greps THIS file for both markers when executing this very ticket. Every mention of a marker below is inline-coded or indented — never at column 0. Keep it that way in everything you add here, including `## Changes`.

## Design

- **Pending queue rows and backlog rows** each get two small inline controls where the T-107 badges render today: a **model chip** and an **effort control**, each showing the marker value when set, or a muted `default` when not. Completed ✅/❌ rows keep the current read-only badges — history rows aren't editable (same asymmetry as move/delete, T-104/T-108).
- **Model chip** → tap opens the model picker dialog (the probed list from T-093/T-105), extended for row use with a free-text input for arbitrary ids and a "Use project default" action that clears the marker (shown only when a marker is set).
- **Effort control** → a compact ghost native select (the `thread-effort-control` pattern): `default` + the five levels; picking a level writes the marker, picking `default` removes it. No dialog — five enum values don't need one, and a native select is the mobile-friendly move.
- **Persistence**: one new endpoint that rewrites marker lines in the ticket file. No run-lock guard — marker edits are ticket-*content* edits, the same class as editor-modal saves, which are deliberately unguarded; the runner reads markers once at `run_ticket()` start. Only list-file rewrites need the 409 (T-104/T-108).

## Work

### 1. API — marker endpoint (`packages/api/src/routes/server.ts`)

- New pure helper next to the parsers, e.g. `setTicketMarker({ content, marker, value }: { content: string; marker: 'Model' | 'Effort'; value: string | null }): string`:
  - Removes the first existing line matching that marker's exact pattern — the SAME regexes as `parseTicketModel` / `parseTicketEffort` (extending the mirror-contract: parser, bash grep, and writer must stay in lockstep; say so in the comment).
  - When `value` is non-null, inserts the marker line directly under the title (the first line starting `# `; if none, at the top of the file). When null, removal is all it does.
  - Setting one marker never touches the other's line.
- New route `PUT /api/projects/:id/tickets/:filename/markers`, Zod body `{ model?: string | null, effort?: EffortSchema | null }` with `model` validated as a single whitespace-free token (regex `/^\S+$/`) — the same shape the marker grammar accepts, rejected 400 otherwise. Each **present** key sets/clears its marker; an absent key is untouched. 404 when the ticket file doesn't exist. Read file → apply `setTicketMarker` per present key → write back.

### 2. App — extract the picker dialog (`packages/app/src/components/model-combobox.tsx`)

Extract the dialog portion of `ModelCombobox` into an exported `ModelPickerDialog` (same file) that `ModelCombobox` itself uses — behavior of every existing combobox instance must be byte-for-byte identical, including the T-105 Refresh action and fallback/cache notes. The dialog gains two optional row-use affordances, hidden for the combobox case:
- a free-text input + confirm for an arbitrary model id (validated non-empty, no whitespace),
- a "Use project default" action (rendered only when the caller says a marker is currently set) that reports a clear.

### 3. App — row controls (`packages/app/src/components/project-settings.tsx`, plus a small component file if cleaner)

- Replace the static model/effort badges on **pending** queue rows and **backlog** rows with the two controls (completed rows keep static badges). `stopPropagation` — rows still open the editor modal.
- One mutation for both controls: `projectsApi.ticketMarkers(projectId, filename, { model?, effort? })` (add to `api.ts`). Per-row pending state on the control being saved; disabled while another marker save is in flight; on success invalidate `['ticketQueue', projectId]` **and** `['ticketContent', params.projectId, filename]` — the editor modal must not clobber a fresh marker with stale content if opened next.
- FRONTEND.md feedback rules apply: visible saving state, inline error on failure, ghost/low-emphasis styling matching the Backlog/Promote/Delete row actions. Tap targets comfortable at ~375px (the table already uses ~44px hit areas); verify both widths per STANDARDS.md visual review.

### 4. Tests

- `setTicketMarker` (pure): sets a marker under the title in a file without one; replaces an existing marker in place; null removes the line; setting `Model` leaves an `Effort` line untouched and vice versa; file without a title line inserts at top; result round-trips through `parseTicketModel`/`parseTicketEffort`; running it twice with the same value is idempotent.
- Route: 404 for a missing ticket file; 400 for a model value with whitespace and for an invalid effort level; a body with only one key touches only that marker; null clears.
- Follow the existing server.test.ts patterns (temp-dir fixtures, no live spawn).

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

Update these files when your ticket changes how something works — a state machine, a business rule, data shape, or a non-obvious constraint. The test: would someone reading the docs now have an accurate mental model of what you just built? If not, fix it.

If nothing needed updating, say why. (Known statements to check: T-102 and T-107 doc sections say per-ticket markers are set "in the ticket editor or at drafting time" / "no per-row editor" — now false. The marker mirror-contract descriptions gain a third party, the writer. And record the guard asymmetry: marker edits are content edits and take no run-lock 409, unlike move/delete.)

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement.
     Do not write test files, test utilities, or test infrastructure based on this section.
     These flows will be verified by a separate gstack QA agent after your implementation is complete. -->

- A pending queue row shows a model chip and an effort control, both reading `default` on a ticket with no markers.
- Tapping the model chip opens the model picker; choosing a model shows a saving state and then the chip displays the chosen id; reloading the page persists it, and opening the ticket in the editor shows the marker line directly under the title.
- With a model set, the picker offers "Use project default"; choosing it clears the chip back to `default` and the marker line is gone from the ticket content.
- The picker's free-text input accepts an arbitrary model id and sets it.
- Picking an effort level in the row's effort control persists the same way; picking `default` clears it.
- Setting one marker does not disturb the other (set both on one ticket, clear one, the other survives).
- Completed rows show plain badges with no tap affordance; backlog rows have the same working controls as pending queue rows.
- The existing model comboboxes (global settings, project model control) look and behave exactly as before, including the Refresh action in the dialog.

## Changes

**API.** `MARKER_PATTERNS` is now the single place `server.ts` spells the two marker
line patterns; `parseTicketEffort`/`parseTicketModel` read off it (via a shared
`parseTicketMarker`) and the new pure `setTicketMarker({ content, marker, value })`
writes off it. The mirror-contract comment now names all three parties — the script's
greps (the authority), the parsers, and the writer — and says what drift costs. New
route `PUT /api/projects/:id/tickets/:filename/markers`, Zod body with `model`
constrained to `/^\S+$/` (the exact token the marker grammar accepts) and `effort` to
`EffortSchema`; present key sets/clears, absent key untouched; 404 on a missing ticket
file. Body is `safeParse`d into an explicit 400 — there's no global Fastify error
handler in this app, so a bare `.parse()` throw would have surfaced as a 500.
**No run-lock 409**, deliberately.

**App.** `ModelPickerDialog` extracted out of `ModelCombobox` (same file), which now
renders it; every existing combobox is unchanged, Refresh included. It gained two
row-only affordances: a free-text id input (`showCustomIdInput`) and
`onUseProjectDefault`, which doubles as the "a marker is set" signal — the row passes
it only when there's an override to clear. New `ticket-marker-controls.tsx` renders a
model chip + ghost effort select on every `pending` queue and backlog row (✅/❌ rows
keep the read-only badges), sharing one mutation and invalidating both `ticketQueue`
and `ticketContent`.

**Files:** `packages/api/src/routes/server.ts`, `server.test.ts` (+14 tests);
`packages/app/src/api.ts`, `components/model-combobox.tsx`,
`components/ticket-marker-controls.tsx` (new), `components/project-settings.tsx`;
docs PRODUCT.md, PRODUCT_ZOOMED.md, ENGINEERING.md, ENGINEERING_ZOOMED.md.

**Decisions.** One mutation per row, not per control: both controls rewrite the whole
ticket file, so two in flight would let the loser write back pre-winner content.
`ticketContent` invalidation is not cosmetic — without it, opening the editor right
after a marker save loads stale content and re-saves over the marker. The
`onUseProjectDefault`-as-presence-signal keeps the dialog from needing to know what a
"marker" is. Row buttons are `px-2 py-1 text-xs` to match the adjacent
Backlog/Promote/Delete, the same "match the row, not the 44px target" call T-107/T-108
made. `setTicketMarker` re-inserts under the title, so setting a marker that lived
mid-file **moves** it up — intentional (one canonical slot), and covered by a test.

**Deviation from the ticket:** none of substance. The ticket asked for the writer to
reuse "the SAME regexes" as the parsers; rather than duplicate two literals I hoisted
both into `MARKER_PATTERNS` and rewrote the parsers to read off it, which makes the
lockstep structural instead of a comment. Parser behavior is unchanged (the `m`-flag
match became a per-line scan; `\r\n` and all existing cases behave identically, and the
existing parser tests still pass untouched).

**Verification.** `tsc --noEmit` clean in all three packages. `packages/api` 263/264 —
the one failure (`transcribe.test.ts`, "locked when OPENAI_API_KEY is unset") is
pre-existing on this host, which has that key set; same failure T-107/T-108 reported.
`packages/app` 38/38. Browser-verified at 1280px and 375px against a **throwaway
scratch project** (temp dir + Mongo record, both removed after; `git status` clean) —
dialocus's own Tickets tab can't be used, since `logs/.running` is held while this very
ticket runs. Observed: both controls reading `default` on an unmarked row; picking a
model from the probed list; the marker line appearing directly under the title; the
free-text input setting an arbitrary id; "Use project default" appearing only once a
marker is set, and clearing it; effort persisting and clearing; setting both then
clearing one leaving the other intact; the editor modal opening on fresh (not stale)
content after a marker save; backlog rows behaving identically; completed rows showing
badges with no tap affordance; row clicks on the chip/select not opening the editor;
the project-level combobox dialog still showing Refresh with no free-text input and no
"Use project default"; no overflow at 375px; zero console errors.
