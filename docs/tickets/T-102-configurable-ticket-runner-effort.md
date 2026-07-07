# T-102: Configurable ticket-runner effort (global default + per-project + per-ticket)

## Goal

T-101 exposed the Claude Code CLI's `--effort <level>` flag (`low`, `medium`, `high`, `xhigh`, `max`) for chat threads and explicitly scoped the ticket runner out. This ticket extends effort to the ticket runner with three layers:

1. **Global default** — `GlobalConfig.ticketEffort`, edited in global settings next to the existing "Ticket execution" model field.
2. **Per-project override** — `Project.ticketEffort`, edited inline on the Tickets tab next to the Run Next / Run All buttons.
3. **Per-ticket override** — an optional marker line in the ticket markdown file itself (format below), shown as a badge on the queue row.

Resolution order: ticket marker → project → global. Design decisions (Neal):
- Same always-pass principle as T-101: the API ALWAYS sets the env var, and the runner ALWAYS passes `--effort` — dialocus fully abstracts the CLI; silently inheriting its default would be a leaky abstraction. Default is `xhigh` (= `DEFAULT_EFFORT`), so behavior is unchanged until someone edits a setting.
- Effort applies to ALL FOUR `claude` spawns in `run-tickets.sh` (coding, handoff recovery, QA, retry coding) — one knob per ticket run, exactly like `$TICKET_MODEL`.
- Ticket **model** stays global-only — do NOT add a per-project model field (explicitly out of scope).

Delivery path mirrors T-091: the runner is a distributed bash script that can't import config, so the API collapses project → global into a `DIALOCUS_TICKET_EFFORT` env var at spawn time. The per-ticket marker is resolved by the script itself, per ticket — so in `--all` mode each ticket in the batch gets its own effort, while a project/global change only applies from the next run (env is fixed at spawn).

### The per-ticket marker

A line in the ticket file, anywhere but conventionally directly under the title, exactly matching (anchored at column 0, nothing else on the line):

    Effort: <level>

where `<level>` is one of the five levels. Both parsers (bash + TS, below) must treat only an exact match as an override.

⚠️ Meta-hazard for the executing agent: the runner greps THIS ticket file for that marker when running this very ticket. Every example of the marker in this file is indented or inline-coded so it does not match at column 0 — keep it that way in anything you write here (including your `## Changes` entry).

## Work

### Shared

1. `packages/shared/src/schemas/global-config.ts`:
   - Add `ticketEffort: EffortSchema.default(DEFAULT_EFFORT)` to `GlobalConfigSchema`, commented alongside the existing `ticketModel` comment (same env-var-handoff rationale — the script can't read config). Old singleton docs missing the field backfill via the zod default in `getConfig`, like `chatEffort`.
   - Add `ticketEffort: EffortSchema.optional()` to `UpdateGlobalConfigSchema`.

2. `packages/shared/src/schemas/project.ts`:
   - `ProjectSchema`: add `ticketEffort: EffortSchema.optional()` — per-project override; absent (or stored null) → use `GlobalConfig.ticketEffort`. Follows the linked-account fields' shape (T-099).
   - `UpdateProjectSchema`: add `ticketEffort: EffortSchema.optional().nullable()` — null clears the override back to "follow global", like the account fields clear back to "host's active login". (The PUT route `$set`s null rather than `$unset`; that's the existing pattern and consumers must use `??`, which treats null and absent identically.)

### API

3. `packages/api/src/routes/server.ts` — `resolveTicketRunEnv` gains a `project` param and sets `DIALOCUS_TICKET_EFFORT: project.ticketEffort ?? config.ticketEffort` next to `DIALOCUS_TICKET_MODEL`. Type the param structurally (`project: { ticketEffort?: Effort | null }`) so the route's raw Mongo doc passes without casting the whole document. The run route (`POST /api/projects/:id/tickets/run`) already has the project fetched — pass it through. Update the function's "exactly one variable" comment to reflect the two variables and why project secrets are still excluded.

4. Same file — the queue endpoint (`GET /api/projects/:id/tickets/queue`) additionally reports each ticket's marker so the UI can badge it:
   - Extract `export function parseTicketEffort({ content }: { content: string }): Effort | null` — returns the level from the first line exactly matching the marker (regex `/^Effort: (low|medium|high|xhigh|max)$/m`), else null. Comment that the pattern MUST stay identical to the marker grep in `scripts/run-tickets.sh` (same mirror-contract as `ticketIdFromFilename`).
   - In the queue route, read each queued ticket's file (it's already reading per-ticket status files in that loop; a missing/unreadable ticket file → null, don't fail the row) and add `effort: Effort | null` to each ticket object in the response.

### Runner (`scripts/run-tickets.sh`)

5. Next to the `TICKET_MODEL` line, add `TICKET_EFFORT="${DIALOCUS_TICKET_EFFORT:-xhigh}"` with a comment: set by the API from `Project.ticketEffort ?? GlobalConfig.ticketEffort`; the hardcoded fallback (direct manual invocation) must equal `DEFAULT_EFFORT` in `packages/shared/src/models.ts`.

6. Add a `ticket_effort()` helper (near `ticket_id_from_filename`): takes the ticket file path, echoes the level from the first line matching the exact marker (e.g. `grep -m1 -E '^Effort: (low|medium|high|xhigh|max)$'`, then strip the prefix), else echoes `$TICKET_EFFORT`. If a line matches `^Effort:` but NOT a valid level, warn on stderr (a typo like `hgih` should not silently run at the fallback without a trace) and echo the fallback. Must never exit non-zero (`set -e` — same caveat as `ticket_id_from_filename`). Comment the mirror-contract with `parseTicketEffort` in `server.ts`.

7. At the top of `run_ticket()`, resolve once into a script-level variable, e.g. `CURRENT_TICKET_EFFORT="$(ticket_effort "$ticket_file")"` — script-level (not local) because `run_qa_agent` reads it the same way it reads `QA_APP_URL`. Append `--effort "$CURRENT_TICKET_EFFORT"` next to `--model "$TICKET_MODEL"` in all four `claude` invocations (coding, handoff recovery, QA agent, retry coding).

### App

8. `packages/app/src/components/global-settings.tsx` — add a "Ticket effort (default)" select in `ModelsSection`, next to the "Ticket execution" model field, following the existing "Chat effort (default)" select exactly (same state/init/save pattern; include `ticketEffort` in the save payload). Hint text: it's the default for the ticket-runner agents; a project or an individual ticket may override it.

9. New `packages/app/src/components/ticket-effort-control.tsx` — a compact select rendered on the Tickets tab next to the Run Next / Run All buttons, modeled on `thread-effort-control.tsx` (ghost-text native select, immediate save, "Saving…" pending indicator, inline error — FRONTEND.md feedback rules). Differences from the thread control:
   - Options: a "default" option labeled with the effective global value (e.g. `effort: default (xhigh)`) plus the five levels. Picking a level saves `{ ticketEffort: level }` via `projectsApi.update`; picking "default" saves `{ ticketEffort: null }` to clear the override.
   - Shown value: `project.ticketEffort` when set, else the "default" option.
   - On success invalidate `['project', projectId]` (and `['projects']`, matching the existing project update mutation).
   - It needs the global value for the default option's label — use the existing `['config']` query (`configApi.get`); while config is loading, label the option just `default`.
   - Add a title/tooltip noting the change applies to the NEXT run (env is fixed when a run spawns).

10. `packages/app/src/components/project-settings.tsx` — render `TicketEffortControl` in the Tickets tab's button row (the `flex items-center gap-3` div holding Run Next / Run All), passing the project and projectId already in scope.

11. Queue rows — using the new `effort` field on the queue response, render a small muted badge (e.g. the level text styled like the existing run-status hints) next to the ticket title when a per-ticket override is present. No per-row editor: setting a per-ticket effort happens by adding the marker line in the ticket editor (or at drafting time).

12. `packages/app/src/api.ts` — the `ticketQueue` response type gains `effort: Effort | null` per ticket. `UpdateProjectInput` / `UpdateGlobalConfigInput` flow from the shared schemas automatically.

### Template

13. `docs/tickets/TEMPLATE.md` — under the title, add an HTML comment documenting the option: to pin this ticket's runner effort, add a line `Effort: <level>` (one of low/medium/high/xhigh/max) at column 0, conventionally directly under the title; otherwise the project/global setting applies. Keep the documentation itself inside the comment so an unedited copy of the template never matches the marker grep.

### Tests

- `global-config.test.ts`: a doc missing `ticketEffort` parses with the `xhigh` default; invalid value rejected on update.
- `server.test.ts`:
  - `resolveTicketRunEnv`: project override wins; falls back to `config.ticketEffort` when the project has none (absent AND null); `DIALOCUS_TICKET_MODEL` still set alongside.
  - `parseTicketEffort`: each valid level parses; no marker → null; invalid level → null; a marker line mid-file is found; a `## Effort` heading or an indented/inline-coded example does NOT match.
  - Extend the existing script-wiring regex tests: the script contains the `TICKET_EFFORT="${DIALOCUS_TICKET_EFFORT:-xhigh}"` default line, and every `claude` call carries `--effort` (mirror the "wires DIALOCUS_TICKET_MODEL into every claude call" test).
- Projects route: `PUT /api/projects/:id` accepts each valid `ticketEffort` level; rejects an invalid value (zod 400); null clears the override (subsequent resolution falls back to global).

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

Update these files when your ticket changes how something works — a state machine, a business rule, data shape, or a non-obvious constraint. The test: would someone reading the docs now have an accurate mental model of what you just built? If not, fix it.

If nothing needed updating, say why.

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement.
     Do not write test files, test utilities, or test infrastructure based on this section.
     These flows will be verified by a separate gstack QA agent after your implementation is complete. -->

- The Tickets tab of project settings shows an effort control next to the Run Next / Run All buttons; on a project with no override it reads `default (xhigh)`.
- User can pick a level (e.g. `low`) in that control, see a saving indicator, and the control then shows the picked level; reloading the page shows it persisted. Picking `default` again clears it back.
- In global settings, user can change the "Ticket effort (default)" and save; the Tickets tab of a project WITHOUT an override shows the new value in its `default (…)` label, while a project WITH an override keeps its own value.
- User opens a ticket in the ticket editor, adds a line reading `Effort: low` directly under the title, saves — the queue row for that ticket now shows a `low` badge.

## Changes

<!-- Required: fill this in before closing the ticket -->
<!-- Meta-hazard honored: every mention of the marker below is inline-coded, never at column 0. -->

Implemented all 13 work items as specified; no deviations.

- **Shared:** `GlobalConfigSchema.ticketEffort` (default `DEFAULT_EFFORT`) + `UpdateGlobalConfigSchema.ticketEffort` in `global-config.ts`; `ProjectSchema.ticketEffort` (`EffortSchema.optional()`) + `UpdateProjectSchema.ticketEffort` (`.optional().nullable()`, null clears to follow-global) in `project.ts`.
- **API (`routes/server.ts`):** `resolveTicketRunEnv` now takes `project` (structural `{ ticketEffort?: Effort | null } & Record<string, unknown>` — the `Record` intersection defeats TS's weak-type check so the raw Mongo doc passes uncast) and sets `DIALOCUS_TICKET_EFFORT: project.ticketEffort ?? config.ticketEffort` next to `DIALOCUS_TICKET_MODEL`; comment updated to "two variables". New exported `parseTicketEffort({ content })` (regex `/^Effort: (low|medium|high|xhigh|max)$/m`, mirror-contract comment). Queue endpoint reads each ticket file (missing/unreadable → null, row never fails) and adds `effort` to each ticket. Run route passes the fetched project through.
- **Runner (`scripts/run-tickets.sh`):** `TICKET_EFFORT="${DIALOCUS_TICKET_EFFORT:-xhigh}"` next to `TICKET_MODEL` (fallback = `DEFAULT_EFFORT`, commented); `ticket_effort()` helper (never exits non-zero; stderr warning on a marker-shaped line with an invalid level); `run_ticket` resolves script-level `CURRENT_TICKET_EFFORT` once per ticket (also echoed in the run banner); `--effort "$CURRENT_TICKET_EFFORT"` appended after `--model` on all four claude spawns (coding, handoff recovery, QA, retry coding).
- **App:** "Ticket effort (default)" select in `ModelsSection` (`global-settings.tsx`, saved with the models payload); new `ticket-effort-control.tsx` (ghost-text select modeled on `thread-effort-control.tsx`; "default" option labeled with the live global value via the `['config']` query, plain `default` while loading; picking default saves `ticketEffort: null`; invalidates `['project', id]` + `['projects']`; in-flight value shown while saving; tooltip notes it applies from the NEXT run); rendered in the Tickets-tab button row in `project-settings.tsx`; queue rows show a muted per-ticket badge when the new `effort` field is set; `api.ts` `ticketQueue` type gains `effort: Effort | null`.
- **Template:** `TEMPLATE.md` documents the marker in an HTML comment with the example line indented (the greps are line-anchored and comment-blind, so even in-comment examples must not sit at column 0).
- **Tests:** `global-config.test.ts` (backfill to `xhigh`; invalid update rejected), `server.test.ts` (project-override wins / absent AND null fall back with model still set; `parseTicketEffort` valid levels, no marker, invalid level, mid-file, heading/indented/inline/trailing-text non-matches; script wiring: env default line + `--effort` on all four claude calls), new `projects.test.ts` (PUT accepts all five levels, rejects invalid leaving the field unchanged, null clears and resolution falls back to global). Also verified `ticket_effort()` by executing it under `set -euo pipefail` against valid/typo/indented/missing files, TEMPLATE.md, and this very ticket file (all fall back cleanly; typo warns).
- **Docs:** PRODUCT.md (chat-only claim replaced with the three-layer ticket-effort description), PRODUCT_ZOOMED.md (new `## Ticket Effort (T-102)` section; T-101 scope sentence updated), ENGINEERING.md (new T-102 bullet; T-091/T-101 bullets' one-variable and chat-only claims updated), ENGINEERING_ZOOMED.md (project + global-config data shapes, T-091 paragraph updated, new "Ticket-runner effort (T-102)" paragraph, marker mirror-contract + meta-hazard note in the QA-loop section).

`pnpm -r exec tsc --noEmit` clean; api suite 214/214; app suite 28/28.
