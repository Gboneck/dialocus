# T-069: Project Next Steps — proposal engine

## Goal

Give each project an opt-in **"Next Steps"** engine. When enabled, an agent studies the
project and proposes up to **3** concrete next steps to improve it. Proposals live in a
sibling folder to tickets (`docs/proposals/`), separate from the ticket queue. The user
**promotes** a proposal to open a discussion thread; after discussing, a **Draft ticket**
action turns the discussion into a real ticket in the queue and removes the proposal. The
generator only ever tops the pool back up to 3 — it never exceeds it.

This feeds the existing dialogue→ticket workflow: a proposal is a seed for a tech-lead
conversation, and a drafted ticket is the output of that conversation.

**Scheduling is out of scope.** Generation is exposed as one idempotent refill endpoint so a
future scheduler can call it unchanged. The schedule mechanism itself is a follow-up (below).

## Work

### Data model & storage

**Proposal files — `docs/proposals/*.md`, one markdown file per proposal.** Sibling to
`docs/tickets/`. No queue file; the folder *is* the list. Each file is a small frontmatter
block followed by a rationale body:

```markdown
---
id: <uuid>
title: <single-line title>
status: proposed
threadId:
createdAt: <iso8601>
---

## Rationale
Why this is worth doing — what's weak or missing today and how this improves it.

## Suggested scope
A rough sketch of the change. NOT a full ticket — that gets drafted later from discussion.
```

- `status` is `proposed` or `promoted`. `threadId` is empty until promoted.
- Frontmatter values are **single-line**. Parse by taking everything after the first `: `
  on each line (so titles may contain `:`). Keep the parser tiny and hand-rolled — **do not
  add a YAML/frontmatter dependency.**
- Filename is a slug derived from the title (`add-cross-thread-search.md`); ensure uniqueness
  by appending `-2`, `-3`, … on collision. The **canonical id is the frontmatter `id`** — the
  API addresses proposals by `id`, never by filename.

**New module `packages/api/src/proposals.ts`** — the only module that touches `docs/proposals/`.
It owns parse/serialize of the frontmatter format and CRUD over the directory:
- `listProposals({ dir })` → parsed proposals (id, title, status, threadId, createdAt, body)
- `readProposal({ dir, id })`
- `createProposals({ dir, items })` — writes files with API-generated `id`/`createdAt`/`status: proposed`
- `setProposalStatus({ dir, id, status, threadId })` — rewrites frontmatter
- `deleteProposal({ dir, id })`
- Export `MAX_PROPOSALS = 3` here (single source of the cap).

Mirror the project-directory resolution already used in `routes/server.ts` (`project.workingDirectory ?? project.directory`, then `join(dir, 'docs', 'proposals')`); create the directory on first write.

**Shared schema (`packages/shared/src/schemas/`)** — add a `ProposalSchema` as the source of
truth for the API response + frontend types:
```ts
ProposalSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  status: z.enum(['proposed', 'promoted']),
  threadId: z.string().uuid().nullable(),
  createdAt: z.string().datetime(),
  body: z.string(),
})
```
Export it from the shared index.

**Project schema** (`schemas/project.ts`) — add `nextStepsEnabled: z.boolean().optional()` to
both `ProjectSchema` and `UpdateProjectSchema` (so the existing `PUT /api/projects/:id` path
toggles it). Default treated as `false` when absent.

**Thread schema** (`schemas/thread.ts`) — add `proposalId: z.string().uuid().nullable().optional()`
(default `null`) to `ThreadSchema`. This is the explicit link from a discussion thread back to
its proposal (traceability — no magic strings). Set on promote, cleared when the proposal is
removed.

### Agents (`packages/api/src/claude-runner.ts`)

Add two one-shot spawns alongside `summarizeMessages`, following its exact spawn/parse shape
(`claude … --output-format stream-json --verbose`, collect assistant text, resolve on close):

1. **`generateProposals({ cwd, deficit, existingTitles })`** — read-only tools
   (`--allowedTools Read,Glob,Grep,Bash`, `--permission-mode bypassPermissions`, like
   `summarizeMessages`). Prompt instructs the agent to study `PRODUCT.md`, `ENGINEERING.md`,
   and the codebase, avoid the `existingTitles`, and propose **exactly `deficit`** improvements.
   It must output **only** a JSON array of `{ title, rationale, scope }` (no prose, no code
   fences). The function extracts the JSON (first `[` … last `]`), validates it, and returns
   the parsed array. The **API**, not the agent, writes the files (reliable id/timestamp).

2. **`draftTicketFromProposal({ cwd, proposal, discussion, ticketFilename })`** — full tools
   (`Read,Edit,Write,Bash,Glob,Grep`, `bypassPermissions`). `discussion` is the formatted
   thread messages. Prompt: read `STANDARDS.md` (and `FRONTEND.md` if UI), base the ticket on
   `docs/tickets/TEMPLATE.md`, and write it to `docs/tickets/<ticketFilename>` incorporating
   the proposal + discussion, then append `<ticketFilename>` to `docs/tickets/queue.txt`.
   Returns when the agent finishes; the route verifies the file exists (below).

### Routes (`packages/api/src/routes/proposals.ts`, registered in `index.ts`)

All routes resolve the project dir the same way as `server.ts`. Guard concurrent expensive
operations with a small in-memory `Set<projectId>` (`proposalsBusy`) — refill and draft-ticket
acquire it and return `409` if already busy (single-user app; keep it simple).

- **`GET /api/projects/:id/proposals`** → `{ proposals: Proposal[] }` (parsed from disk,
  sorted by `createdAt`). Does not require the feature enabled (so re-enabling shows preserved
  proposals).

- **`POST /api/projects/:id/proposals/refill`** — the idempotent generation cycle:
  1. If `project.nextStepsEnabled !== true` → `400 { error: 'Next Steps not enabled' }`.
  2. Count existing proposals (any status). `deficit = MAX_PROPOSALS - count`. If `deficit <= 0`
     → return `{ generated: 0, proposals }` (no-op).
  3. Acquire busy lock (else `409`). Call `generateProposals({ deficit, existingTitles })`,
     `createProposals(...)` the results, release lock.
  4. Return `{ generated, proposals }`.
  This endpoint is the unit a future scheduler calls — safe to invoke repeatedly.

- **`POST /api/projects/:id/proposals/:proposalId/promote`**:
  1. Load proposal; `404` if missing; if already `promoted` return its existing thread (`200`).
  2. Create a **`tech-lead`** thread (insert into `threads`, same shape as
     `POST /api/projects/:id/threads`) titled from the proposal, with `proposalId` set, and a
     first **user** message seeding the discussion with the proposal title + rationale + scope
     and the instruction that the goal is to refine this into a ticket. (Seed the message only;
     do not spawn the agent here — the user drives the conversation.)
  3. `setProposalStatus(proposed→promoted, threadId)`.
  4. Return `{ thread }` so the UI can navigate to it.

- **`POST /api/projects/:id/proposals/:proposalId/draft-ticket`**:
  1. Proposal must be `promoted` with a `threadId` → else `400`.
  2. Acquire busy lock (else `409`). Compute the next ticket number by scanning
     `docs/tickets/*.md` for the max `T-(\d+)` and incrementing; build `ticketFilename`
     `T-NNN-<slug>.md` from the proposal title.
  3. Load the thread's messages, format them as the `discussion`, call
     `draftTicketFromProposal({ proposal, discussion, ticketFilename })`.
  4. **Verify** `docs/tickets/<ticketFilename>` now exists. If yes → `deleteProposal(id)` and
     clear `proposalId` on the thread; return `{ ticketFilename }`. If the file was not created
     → do **not** delete the proposal; return `500 { error }`. Release lock in all paths.

- **`DELETE /api/projects/:id/proposals/:proposalId`** (dismiss) — delete the proposal file.
  If it was `promoted`, also clear `proposalId` on its thread (leave the thread intact). This
  frees a slot so refill can repopulate. Return `204`. **Without dismiss the cap-3 logic
  deadlocks on proposals the user doesn't want — it is part of this ticket, not optional.**

### Frontend — "Next Steps" subtab (`packages/app/src/components/project-settings.tsx`)

Add `'next-steps'` to the `SettingsTab` union and a "Next Steps" tab button, styled like the
existing subtab buttons. Extract the panel into a `NextStepsSettings` component (one concern
per file — `components/next-steps-settings.tsx`, mirroring `secrets-settings.tsx`/`deploy-settings.tsx`).

Add the API client methods to `packages/app/src/api.ts` and use **TanStack Query** for the
proposals list and **mutations** for refill/promote/dismiss (server state per FRONTEND state
rules). Every action needs feedback (loading/disabled button + cache invalidation per FRONTEND).

- **Enable toggle** (shadcn `Switch`) bound to `project.nextStepsEnabled` via the existing
  project update mutation. Invalidate the project query on success.
- **Disabled** → show only the toggle and a one-line explanation. Do **not** list or generate
  proposals. Existing files are preserved on disk (re-enabling shows them again).
- **Enabled**:
  - **"Generate proposals"** button → `refill`. Disabled while running (spinner) and when the
    list is already at `MAX_PROPOSALS` (show why, e.g. "At capacity (3)"). Invalidate the
    proposals query on success.
  - **Proposals list** (≤3). Render each as a section — **title as a heading, rationale below,
    an action row** — separated by whitespace, **not** gray card panels (FRONTEND: whitespace
    over borders/backgrounds; avoid fake cards). Per-proposal actions:
    - `proposed`: **Promote** (outline) and **Dismiss** (ghost). Promote navigates to the new
      thread on success.
    - `promoted`: an "In discussion" label, an **Open thread** link (navigates to the thread),
      and **Dismiss**.
  - Empty state when enabled with no proposals: a short prompt to generate.

Buttons: at most one primary per area (FRONTEND) — keep Promote/Generate as outline, secondary
actions ghost.

### Frontend — Draft ticket from the discussion thread (`packages/app/src/components/message-panel.tsx`)

The promoted thread is where drafting happens (the natural moment after discussing). When the
loaded thread has a `proposalId`, show a slim banner above the feed:
"Discussing a proposal · **Draft ticket**". The Draft ticket button → `draft-ticket` mutation
(spinner while the agent runs — this is a multi-second spawn, like compress). On success, show
the drafted filename (e.g. "Drafted T-070"), and invalidate the project's tickets-queue query
and the proposals query (the proposal is now gone). `proposalId` comes from `GET /api/threads/:id`
(already returns the full thread once the schema field is added).

This is the single canonical Draft action — the Next Steps subtab shows promoted proposals as
"In discussion" with a link into the thread, but does not duplicate a Draft button.

### Non-goals (do not do in this ticket)

- **No scheduler.** Generation is the manual "Generate proposals" button calling `refill`.
  Automatic/scheduled refill is a follow-up.
- No mobile-specific layout for the Next Steps subtab (follows the desktop settings shape;
  mobile settings are a separate track per T-068).
- Do not enforce or change the existing thread permission/mode behavior.
- Do not add a frontmatter/YAML library.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

Update these files when your ticket changes how something works — a state machine, a business rule, data shape, or a non-obvious constraint. The test: would someone reading the docs now have an accurate mental model of what you just built? If not, fix it.

Likely relevant here:
- **PRODUCT.md** — add Next Steps to "What's Built" (per-project proposal engine: study → up to 3 proposals → promote to a tech-lead thread → draft ticket → proposal removed → refill to 3). Remove it from the missing list if implied.
- **PRODUCT_ZOOMED.md** — the proposal lifecycle state machine (`proposed → promoted → drafted(removed)` and `dismissed`), the cap-of-3 accounting (promoted proposals still count), and the enable/disable preserve-and-hide behavior.
- **ENGINEERING.md / ENGINEERING_ZOOMED.md** — the new "Next Steps" subsystem: `docs/proposals/` file format + `proposals.ts` store, the idempotent `refill` endpoint (schedule-ready), the two one-shot agents in `claude-runner.ts`, the thread `proposalId` link, and the draft-ticket verify-then-remove flow.
- Add/maintain a CLAUDE.md where a new module directory warrants one (per STANDARDS).

If a file needs no change, say why.

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement.
     Do not write test files, test utilities, or test infrastructure based on this section.
     These flows will be verified by a separate gstack QA agent after your implementation is complete. -->

Verify in the browser (agent-backed steps may take several seconds):

- A project's Settings has a "Next Steps" subtab. With the feature off, the tab shows only an enable toggle.
- Enabling Next Steps reveals a "Generate proposals" button and an empty state.
- Clicking "Generate proposals" produces up to 3 proposals, each showing a title and rationale. Clicking it again when 3 exist is disabled / does nothing (stays at 3).
- Promoting a proposal creates a thread and navigates to it; back in the Next Steps tab that proposal shows "In discussion" with a link to the thread.
- In the promoted thread, a banner offers "Draft ticket". Clicking it (after some discussion) creates a new ticket visible in the project's Tickets subtab queue, and the proposal disappears from Next Steps.
- After a proposal is drafted or dismissed, "Generate proposals" can refill the pool back toward 3.
- Dismissing a proposal removes it from the list.
- Disabling Next Steps collapses the panel back to just the toggle; re-enabling shows the previously generated proposals again (they were preserved).

## Changes

**Built the Next Steps proposal engine end-to-end.**

Backend:
- `packages/shared/src/schemas/proposal.ts` (new) — `ProposalSchema`/`Proposal`, exported from the shared index.
- `packages/shared/src/schemas/project.ts` — `nextStepsEnabled` on `ProjectSchema` + `UpdateProjectSchema`.
- `packages/shared/src/schemas/thread.ts` — `proposalId` on `ThreadSchema` (explicit thread→proposal link).
- `packages/api/src/proposals.ts` (new) — the only module touching `docs/proposals/`; hand-rolled single-line frontmatter parse/serialize (no YAML dep), CRUD, `MAX_PROPOSALS = 3`.
- `packages/api/src/claude-runner.ts` — `generateProposals` (read-only, returns parsed JSON drafts) + `draftTicketFromProposal` (full tools), both via a shared `collectAssistantText` helper.
- `packages/api/src/routes/proposals.ts` (new) + registration in `index.ts` — list / refill / promote / draft-ticket / dismiss, guarded by an in-memory `proposalsBusy` set.

Frontend:
- `packages/app/src/api.ts` — `proposalsApi` (list/refill/promote/draftTicket/dismiss) + `Proposal` import.
- `packages/app/src/components/next-steps-settings.tsx` (new) — the subtab: enable toggle, Generate, proposals list (whitespace sections, not cards), Promote/Dismiss/Open thread.
- `packages/app/src/components/project-settings.tsx` — `'next-steps'` tab wired in.
- `packages/app/src/components/message-panel.tsx` — Draft-ticket banner when the thread has a `proposalId` (the single canonical Draft action).

Docs: PRODUCT.md (What's Built), PRODUCT_ZOOMED.md (proposal lifecycle state machine, cap-of-3 accounting, preserve-and-hide), ENGINEERING.md (Next Steps subsystem bullet), ENGINEERING_ZOOMED.md (file format, API-assigned ids, two agents, route sharp edges, `proposalId` link). No new CLAUDE.md — the new code is single files in existing dirs that follow the prevailing no-CLAUDE.md convention; `docs/proposals/` holds data, not code.

**Deviation from spec:** the ticket calls for a shadcn `Switch`, but the app ships no shadcn Switch (only a `dialog` primitive; only `@radix-ui/react-dialog` is installed). Rather than add a dependency, the enable toggle is a small accessible `role="switch"` button styled with Tailwind, consistent with the codebase's raw-Tailwind reality.

---

## Follow-ups (not part of this ticket)

- **Scheduled refill.** A scheduler that periodically calls `POST /api/projects/:id/proposals/refill`
  for projects with Next Steps enabled (dialocus has no scheduler today — this is its first one).
- Mobile layout for the Next Steps subtab (tracks with the broader mobile-settings follow-up from T-068).
