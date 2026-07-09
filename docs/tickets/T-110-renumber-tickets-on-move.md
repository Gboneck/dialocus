# T-110: Tickets lose their number on demote, gain a fresh one on promote

## Goal

A ticket number (`T-NNN`) should mean "scheduled to run, in this position in the sequence." Today a demoted ticket carries its number into the backlog and keeps it forever, so numbers get reserved by tickets that may never run, and a ticket promoted a month later runs out of order under a stale number.

New rule (Neal): **demoting to the backlog strips the number; promoting to the queue assigns the next free one.**

The number is not stored anywhere — it is derived from the filename by `ticketIdFromFilename` (`server.ts:31`) and its bash mirror `ticket_id_from_filename` (`run-tickets.sh:201`). So this is a **file rename** on move, plus a rewrite of the ticket's `# T-NNN: Title` H1 so the file doesn't contradict its own name (decision: Neal — the runner embeds the ticket file in the agent prompt, so a mismatch actively misleads the coding agent).

Decisions (Neal):
- The H1 is rewritten on both moves.
- The tech-lead agent stops numbering tickets it writes straight to the backlog — they are born unnumbered and get their number on promotion.
- ✅/❌ lines stay immutable and unmovable. Nothing changes for them.

## Design

- **Demote** (`queue → backlog`): `T-104-backlog-ticket-queue.md` → `backlog-ticket-queue.md`; H1 `# T-104: Backlog ticket queue` → `# Backlog ticket queue`.
- **Promote** (`backlog → queue`): `backlog-ticket-queue.md` → `T-NNN-backlog-ticket-queue.md`; H1 → `# T-NNN: Backlog ticket queue`.
- **Numbers are never reused.** Next number = (max `T-NNN` found across every line of `queue.txt` **including ✅/❌ history lines**, every line of `backlog.txt`, and every `docs/tickets/*.md` filename) + 1, zero-padded to at least 3 digits. Reuse would collide with the previous run's `logs/T-104.log` and `logs/T-104-status.json`, which are keyed by ticket id. Scanning all three sources means a deleted ticket's number still isn't recycled while its history line survives.
- **Already-numbered backlog tickets exist today** (e.g. lexome's `backlog.txt` lists `T-012-…`, `T-011-…`). Do not migrate them. Promoting one strips its old number and assigns a fresh one — the same code path as an unnumbered ticket, since the rename is `strip, then add`.
- **Comment lines and ordering in `backlog.txt` are preserved.** lexome's backlog carries load-bearing `#` comments about run order; demote appends at the end, promote removes only the ticket's own line, and neither touches comments. This already holds via `removeMovableTicket` / `appendTicket` — just don't regress it.
- The number's absence is what marks a ticket as parked; a backlog ticket therefore has no ticket id to show in the table.

## Work

### 1. Pure helpers — `packages/api/src/routes/ticket-lists.ts`

Line rewriting already lives here; filename/heading rewriting belongs beside it.

- `stripTicketNumber(filename: string): string` — `T-104-foo.md` → `foo.md`; a filename with no `T-NNN-` prefix is returned unchanged (idempotent).
- `numberTicketFilename({ filename, number }: { filename: string; number: number }): string` — strips any existing number first, then prefixes `T-<zero-padded>-`. Padding: at least 3 digits, wider if the number exceeds 999.
- `nextTicketNumber({ lines, filenames }: { lines: string[]; filenames: string[] }): number` — max `T-(\d+)` seen in either input, plus one; 1 when none. Must read numbers off `✅`/`❌`-marked lines too (use `ticketFilenameOnLine` to strip markers first).
- `setTicketHeading({ content, number, title }: { content: string; number: number | null; title: string }): string` — rewrites the first `# ` line to `# T-NNN: <title>` when `number` is given, or `# <title>` when null. If the file has no `# ` line, leave the content untouched (don't invent a heading).
  - Title source: the existing H1's text with any leading `T-NNN: ` stripped. When the file has no H1, fall back to the title derived from the filename the way `readTicketListRows` already does. Deriving from the H1 preserves the human-written title's capitalization and punctuation, which the filename slug has thrown away.

### 2. Move endpoint — `packages/api/src/routes/server.ts` (~line 445)

`POST /api/projects/:id/tickets/move` gains the rename. Order of operations matters; the existing handler's remove-before-append comment explains why. New sequence, after the existing 409 run-lock guard and the `removeMovableTicket` 404 check:

1. Compute the new filename: `stripTicketNumber` for `to: 'backlog'`; `numberTicketFilename` with `nextTicketNumber` for `to: 'queue'`.
   - Read both list files and the `docs/tickets/` directory listing to feed `nextTicketNumber`.
2. Read the ticket file, apply `setTicketHeading`, write it to the **new** path, then `unlink` the old path. (Write-then-unlink, so a crash between them leaves both files rather than none. The stale one is then unreferenced by any list — recoverable.)
   - A missing ticket file is not fatal: rename nothing, still move the line. A list line whose `.md` file is gone already renders as a row today.
3. Write the source list with the old filename's line removed, then append the **new** filename to the destination list.
4. Respond `{ ok: true, filename: <new filename> }` so the client can tell what happened.

Guard: if the computed new filename already exists on disk, respond 409 rather than clobbering it.

### 3. Ticket table — `packages/app/src/components/project-settings.tsx`

- Backlog rows have no ticket id. `ticketIdFromFilename` currently falls back to the whole basename, which would fill the ID column with a slug. Render `—` (muted) in the ID column for rows with no `T-NNN`. Add `ticketId: string | null` to the row shape in `readTicketListRows` (null when the filename carries no number) rather than teaching the UI to re-parse filenames — the server already owns that derivation.
  - `ticketIdFromFilename` itself is unchanged: it's the mirror-contract with the runner, which only ever sees queue tickets. Don't touch it.
  - Backlog rows use `ticketId` as their React `key` today; switch to `filename`, which is unique in a list.
- The Promote/Backlog buttons already invalidate `['ticketQueue', projectId]`, which is enough — the renamed row arrives from the server. Also invalidate `['ticketContent', projectId, oldFilename]` so a stale editor-modal cache entry can't resurrect the old name.

### 4. Tech-lead prompt — `packages/api/src/claude-runner.ts`

The tech-lead mode prompt (~line 82) and `DEV_FLOW_PREAMBLE` (~line 25) tell the agent to write tickets to `docs/tickets/`. Add the numbering convention: a ticket written straight to `backlog.txt` gets an **unnumbered** filename (`<slug>.md`) and a plain `# Title` heading; only tickets listed in `queue.txt` get `T-NNN-<slug>.md`. Promotion assigns the number, so the agent must never pick one for a backlog ticket.

`draftTicketFromProposal` (~line 546) always appends to `queue.txt`, so it keeps numbering. No change there.

### 5. Tests

- `stripTicketNumber`: strips a prefix; leaves an unnumbered name alone; idempotent under double application.
- `numberTicketFilename`: numbers an unnumbered name; *replaces* an existing number (the promote-a-numbered-backlog-ticket case); pads to 3 digits; a 4-digit number is not truncated.
- `nextTicketNumber`: reads numbers off ✅/❌ lines; considers filenames not present in any list; returns 1 for empty inputs; a gap in the sequence does not get filled (max+1, never lowest-free).
- `setTicketHeading`: adds a number to a plain heading; strips it; replaces an existing number; preserves the title's original capitalization/punctuation; a file with no `# ` line is returned unchanged; round-trips (number → strip → number yields the original heading).
- Move endpoint (HTTP-level, temp-dir fixtures, following T-108's tests): demote renames the file, strips the H1, and lists the stripped name in `backlog.txt`; promote assigns max+1 across both lists and the directory, renames, rewrites the H1, and appends the new name to `queue.txt`; promoting an already-numbered backlog ticket renumbers it; the 409 run-lock guard still fires before any rename; a comment line in `backlog.txt` survives both moves; a colliding destination filename 409s.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

Update these files when your ticket changes how something works — a state machine, a business rule, data shape, or a non-obvious constraint. The test: would someone reading the docs now have an accurate mental model of what you just built? If not, fix it.

If nothing needed updating, say why. (This ticket changes what a ticket number *means* — a queue-membership fact, not an identity — and makes move a content-mutating operation. Both belong in the docs. The T-104 sections describe move as pure line rewriting; that is now false. Record the never-reuse rule and why: `logs/<id>.log` and `<id>-status.json` are keyed by ticket id.)

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement.
     Do not write test files, test utilities, or test infrastructure based on this section.
     These flows will be verified by a separate gstack QA agent after your implementation is complete. -->

- Demoting a pending queue ticket moves it to the Backlog, where its row shows `—` in the ID column and its title unchanged. Opening it in the editor shows the H1 with no `T-NNN:` prefix, and the filename in the editor has no number.
- Promoting that ticket returns it to the end of the queue with a **new** number, one higher than the highest number anywhere in either list — not the number it had before. The H1 and the filename both carry the new number.
- Promoting a backlog ticket that still has an old number (from before this change) gives it a fresh number rather than keeping the old one.
- Comment lines in the Backlog list are preserved across a promote and a demote.
- While a ticket run is in progress, Promote/Backlog remain disabled and no file is renamed.

## Changes

**All four doc files updated** — this ticket changes what a ticket number *means* (a queue-membership fact, not an identity) and makes move a content-mutating operation, so the T-104 descriptions of move as pure line rewriting were left actively false.

- **PRODUCT.md** — extended the queue/backlog sentence: numbers mean "scheduled to run", promote assigns / demote strips, backlog rows show `—`, numbers are never reused, tech-lead writes backlog tickets unnumbered.
- **PRODUCT_ZOOMED.md** — new subsection "A ticket number means 'scheduled to run' (T-110)" under Ticket Queue vs Backlog: the demote/promote rename table, why the H1 is rewritten (the runner embeds the ticket file in the agent prompt), the never-reuse rule and its cause (`logs/<id>.log` keyed by number), and the three consequences (no backlog ID, legacy numbered backlog tickets renumber on promote, tech-lead stops numbering).
- **ENGINEERING.md** — new bullet stating move is no longer a pure line rewrite; names the four helpers, the three number sources, write-then-unlink, the collision 409, and why `ticketIdFromFilename` stays untouched while a separate nullable `ticketNumber` carries display.
- **ENGINEERING_ZOOMED.md** — new sharp-edge block after the run-lock-guard list, plus an amendment to guard rule #4: move is now *both* a list rewrite and a content rewrite, and keeps the 409 because the list rewrite is the racing part.

**Deviation from the spec, deliberate.** Work item 3 said to make the row's `ticketId` nullable. I added a separate nullable `ticketNumber` instead and left `ticketId` alone. `ticketId` is also the key for `logs/<id>-status.json` and the `/run-status` + `/run-log` endpoints, and `ticketIdFromFilename`'s fallback for an unnumbered filename is the basename — so a legacy unnumbered *queue* ticket (`01-project-docs.md`, supported since T-067) has a real, working run-status id that is not a `T-NNN`. Nulling `ticketId` would have rendered `—` correctly but broken run progress for exactly those tickets. `ticketNumber` gets the ID column (`—` when null); `ticketId` keeps the runner contract. The spec's stated intent — the server owns the derivation, no slug in the ID column — holds either way.

Backlog rows render `ticket.ticketNumber ?? '—'` rather than a hardcoded `—`: legacy numbered backlog tickets (lexome's `T-012-…`) are explicitly not migrated, and hiding a number that really is in the filename would make the table lie. Promoting one still replaces the stale number.
