# T-107: Per-ticket and per-project ticket-runner model

## Goal

T-091 made the ticket-runner model a single global setting (`GlobalConfig.ticketModel`). T-102 built three-layer resolution for runner *effort* (ticket marker → project → global) and explicitly scoped the model out of the project layer. Decision (Neal): extend the model to the same three layers — **ticket marker supersedes project model supersedes global model**.

1. **Global default** — `GlobalConfig.ticketModel` (exists, T-091). Unchanged.
2. **Per-project override** — new `Project.ticketModel`, edited on the Tickets tab next to the effort control.
3. **Per-ticket override** — an optional marker line in the ticket markdown file (format below), shown as a badge on queue/backlog rows.

Two further decisions, matching existing precedent:
- **Free text, single token.** Model ids can't be enumerated like effort levels; everywhere else the model field is free text passed straight to `--model`. The marker accepts any whitespace-free token. A well-formed but nonexistent id fails at spawn — the same failure as typing it into the global setting.
- **All four spawns.** The resolved model applies to every `claude` call in that ticket's run (coding, handoff recovery, QA, retry coding) — one knob per ticket run, the same call T-091 and T-102 made.

Delivery mirrors T-102 exactly: the API collapses project → global into `DIALOCUS_TICKET_MODEL` at spawn time (this variable already exists — it just gains the project layer); the script resolves the per-ticket marker itself, so in `--all` mode each ticket in the batch runs on its own model, while a project/global change applies from the next run.

**This partially reverses a recorded T-102 decision.** "Ticket model stays global-only — do NOT add a per-project model field" is written into the T-102 ticket and into the product/engineering docs. The ticket file is immutable history; the doc statements must be rewritten (see Doc Changes) or a future agent will treat global-only as an invariant.

### The per-ticket marker

A line in the ticket file, anywhere but conventionally directly under the title, exactly matching (anchored at column 0, nothing else on the line, value is one whitespace-free token):

    Model: <model-id>

⚠️ Meta-hazard for the executing agent, same as T-102: the runner greps THIS ticket file for that marker when running this very ticket. Every example of the marker in this file is indented or inline-coded so it never matches at column 0 — keep it that way in everything you write here, including your `## Changes` entry.

## Work

### Shared

1. `packages/shared/src/schemas/project.ts`:
   - `ProjectSchema`: add `ticketModel: z.string().min(1).optional()` — per-project override; absent (or stored null) → use `GlobalConfig.ticketModel`. Sits beside `ticketEffort` (T-102) with the same shape and a comment naming the resolution chain.
   - `UpdateProjectSchema`: add `ticketModel: z.string().min(1).optional().nullable()` — null clears the override back to "follow global", exactly like `ticketEffort`.

### API — `packages/api/src/routes/server.ts`

2. `resolveTicketRunEnv` (~line 94): `DIALOCUS_TICKET_MODEL` becomes `project.ticketModel ?? config.ticketModel`. Widen the structural param to `{ ticketEffort?: Effort | null; ticketModel?: string | null } & Record<string, unknown>`. Update the header comment — it currently describes the model variable as carrying "the configured ticket-execution model (T-091)"; both variables now carry project-over-global, with the per-ticket marker resolved by the script.

3. New exported `parseTicketModel({ content }: { content: string }): string | null` beside `parseTicketEffort` (~line 114): the value from the first line matching `/^Model: (\S+)$/m`, else null. Comment the mirror-contract: the pattern MUST stay identical to the marker grep in `ticket_model()` in `scripts/run-tickets.sh`.

4. In `readTicketListRows` (~line 180), the per-row file read already exists for `parseTicketEffort` — parse the model from the same content and add `model: string | null` to `TicketRow`. Backlog rows get it too (they already carry `effort`). Missing/unreadable file → null, never a failed row.

### Runner — `scripts/run-tickets.sh`

5. Add a `ticket_model()` helper next to `ticket_effort()`: takes the ticket file path; echoes the value from the first line matching `^Model: [^[:space:]]+$` (strip the prefix), else echoes `$TICKET_MODEL`. If a line matches `^Model:` but not the full shape (e.g. spaces in the value), warn on stderr and echo the fallback — a malformed marker must leave a trace, not silently run on the default. Must never exit non-zero (`set -e`, same caveat as `ticket_effort`). Comment the mirror-contract with `parseTicketModel`.

6. At the top of `run_ticket()`, resolve once into a script-level variable next to `CURRENT_TICKET_EFFORT`: `CURRENT_TICKET_MODEL="$(ticket_model "$ticket_file")"` — script-level, not local, because `run_qa_agent` reads it the same way. Echo it in the run banner beside the effort. Replace `--model "$TICKET_MODEL"` with `--model "$CURRENT_TICKET_MODEL"` at all four `claude` call sites (coding, handoff recovery, QA, retry coding). `$TICKET_MODEL` remains the env-fed fallback inside `ticket_model()` only.

### App

7. New `packages/app/src/components/ticket-model-control.tsx` — the per-project override control, rendered in the Tickets tab button row next to `TicketEffortControl` (`project-settings.tsx`). Model it on `ticket-effort-control.tsx` for state/save/feedback, but the input is a `ModelCombobox` (free text + picker dialog) rather than a select:
   - Empty field = follow global: show placeholder `default (<GlobalConfig.ticketModel>)` using the existing `['config']` query (plain `default` while config loads).
   - Typing commits on blur/Enter; picking from the combobox dialog commits immediately; clearing the field to empty saves `{ ticketModel: null }`. Non-empty commits save `{ ticketModel: value }` via `projectsApi.update`.
   - FRONTEND.md feedback rules: saving indicator, inline error; on success invalidate `['project', projectId]` and `['projects']`. Tooltip noting the change applies to the NEXT run (env is fixed at spawn).
   - The button row (`flex items-center gap-3`) gets crowded with Run Next / Run All / effort / model — let it wrap (`flex-wrap`) and verify at ~375px per STANDARDS.md visual review.

8. Queue and backlog rows (`project-settings.tsx`): when the new `model` field is set, render a muted badge next to the existing effort badge (same styling, title/tooltip naming the per-ticket marker). No per-row editor — the marker is set in the ticket editor or at drafting time, like effort.

9. `packages/app/src/api.ts`: `TicketRow` type gains `model: string | null`. `UpdateProjectInput` flows from the shared schema automatically.

10. `packages/app/src/components/global-settings.tsx`: the "Ticket execution" combobox's helper text still implies global-only — extend it with the same clause the effort hint uses: a project or an individual ticket may override it.

### Template

11. `docs/tickets/TEMPLATE.md`: extend the existing marker HTML comment to also document `Model: <model-id>` (any single whitespace-free token, conventionally under the title, column 0). Keep the example indented inside the comment so an unedited template never matches either grep.

### Tests

- Projects route: `PUT /api/projects/:id` accepts a `ticketModel` string; rejects empty string (zod 400); null clears the override and resolution falls back to global.
- `server.test.ts`:
  - `resolveTicketRunEnv`: `project.ticketModel` wins; falls back to `config.ticketModel` when absent AND when null; `DIALOCUS_TICKET_EFFORT` still resolved alongside.
  - `parseTicketModel`: a valid single-token marker parses (including mid-file); no marker → null; a value containing spaces → null; an indented or inline-coded example → null; a `## Model` heading → null.
  - Extend the script-wiring regex tests: `ticket_model()` exists and every `claude` call carries `--model "$CURRENT_TICKET_MODEL"` (mirroring the T-102 `--effort` assertion).
- Exercise `ticket_model()` under `set -euo pipefail` against valid / malformed / missing-marker files, TEMPLATE.md, and this ticket file itself (all must fall back cleanly; malformed warns) — the same verification T-102 did for `ticket_effort()`.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

Update these files when your ticket changes how something works — a state machine, a business rule, data shape, or a non-obvious constraint. The test: would someone reading the docs now have an accurate mental model of what you just built? If not, fix it.

If nothing needed updating, say why. (Known trap: T-102's "ticket model stays global-only" decision is recorded in these docs — e.g. the T-102 sections of PRODUCT_ZOOMED.md and ENGINEERING_ZOOMED.md, and the T-091 model-selection descriptions. Find and rewrite every statement of it, the same way T-105 had to hunt down the "no cache" invariant.)

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement.
     Do not write test files, test utilities, or test infrastructure based on this section.
     These flows will be verified by a separate gstack QA agent after your implementation is complete. -->

- The Tickets tab shows a model control next to the effort control; on a project with no override its placeholder reads `default (<the global ticket-execution model>)`.
- User types a model id into that control and blurs: a saving indicator appears, and after a reload the override persists. Clearing the field back to empty restores the `default (…)` placeholder.
- Changing the global "Ticket execution" model updates the `default (…)` placeholder on a project without an override; a project with an override keeps showing its own value.
- User opens a ticket in the editor and adds a line reading `Model: claude-sonnet-5` (at the start of a line, directly under the title), saves — the queue row now shows a model badge alongside any effort badge.
- Running that ticket produces a run log whose session-start line (`▶ session started · …`) echoes the marker's model rather than the project/global one.

## Changes

The ticket-runner **model** now resolves through the same three layers as effort —
per-ticket marker → `Project.ticketModel` → `GlobalConfig.ticketModel` — with the
same API/script split: `resolveTicketRunEnv` collapses project over global into
`DIALOCUS_TICKET_MODEL` at spawn, and `ticket_model()` resolves the marker per
ticket into `CURRENT_TICKET_MODEL`, which all four `claude` calls now pass to
`--model`. (Every marker example in this file stays indented or inline-coded so the
runner's column-0 grep never matches it while running this very ticket.)

**Docs — all four updated.** The T-102 "ticket model stays global-only" decision was
recorded in four places; every one was rewritten rather than left to contradict the code:

- **PRODUCT.md** — the closing sentence of the built-features paragraph said the ticket
  model "remains global-only." Replaced with the three-layer description, explicitly
  noting it reverses T-102.
- **PRODUCT_ZOOMED.md** — two edits. The T-091 model-selection section now says the
  global value is the *last* of three layers; the T-102 effort section lost its
  trailing "there is deliberately no per-project model field" and gained a new
  `### Ticket-runner model: the same three layers (T-107)` subsection covering the
  resolution chain, the free-text-not-enum rationale, and the malformed-marker warning.
- **ENGINEERING.md** — the T-091 bullet no longer claims the env carries
  `config.ticketModel` directly; the T-102 bullet became a combined "Configurable
  ticket-runner model and effort (T-102, T-107)" bullet describing both knobs' shared
  shape and the two mirror-contract pairs.
- **ENGINEERING_ZOOMED.md** — the `GlobalConfig` shape line for `ticketModel` now names
  its two overrides; the T-091 subsection was rewritten around the three layers,
  `CURRENT_TICKET_MODEL`, and the free-text decision; the T-102 subsection's
  "stays global-only" sentence now records that T-107 reversed it.

**Notable decisions.**
- `ModelCombobox` gained an optional `onCommit` — "the user finished choosing" — fired
  on blur, Enter, and dialog-pick. The Global Settings fields (which have their own Save
  button) omit it and are unchanged; `TicketModelControl` saves on it. Without this there
  was no way to distinguish a keystroke from a pick.
- The badge markup was extracted to one `TicketMarkerBadges` component because the queue
  and backlog rows both needed a second badge.
- `PUT` rejects `ticketModel: ""` (zod `min(1)`) rather than treating it as "clear" —
  `--model ''` is not a model. The UI never sends it: an emptied field sends `null`.

**Verified.** `tsc --noEmit` clean across shared/api/app. 29/29 tests pass in the two
touched suites (246 total; 1 pre-existing unrelated failure in `transcribe.test.ts` that
also fails on a clean `HEAD` — this host has `OPENAI_API_KEY` set and that test asserts
the unset behavior). `ticket_model()` exercised under `set -euo pipefail` against valid /
mid-file / spaced-value / empty-value / no-marker files plus TEMPLATE.md and this ticket
file: every fallback path returns cleanly with `rc=0`, and the two malformed shapes warn
on stderr. Browser-verified at 1280px and 375px against the running dev server: the model
field renders `default (claude-opus-4-8)` on a project with no override,
`scrollWidth === 375` (the button row wraps rather than overflowing), zero console
errors. Typing + blur persisted and survived a reload; clearing the field restored the
placeholder and stored `null`; picking from the model dialog committed immediately and
closed it; a temporary marker on a completed ticket rendered the muted badge beside the
title (fixture reverted, `git diff` clean).
