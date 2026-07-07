# T-101: Per-thread chat effort setting

## Goal

The Claude Code CLI supports `--effort <level>` (values: `low`, `medium`, `high`, `xhigh`, `max`), which controls reasoning depth and token spend per session — it works in headless `-p` mode. Expose this for chat threads the same way the chat model is exposed (T-090): a global default in settings plus a per-thread override in the thread header.

Design decision (Neal): we ALWAYS store a default effort and ALWAYS pass `--effort` on chat spawns. Dialocus is meant to fully abstract the CLI — silently inheriting the CLI's own default would be a leaky abstraction. The default is `xhigh`, which matches Claude Code's current default, so existing threads behave identically after this ships.

Scope: **chat threads only.** Do NOT add effort to summarize/proposal/draft-ticket spawns or the ticket runner — those stay on the CLI default. New tickets can extend later if wanted.

## Work

### Shared

1. In `packages/shared/src/models.ts` (colocate with the model constants — same "one source of truth for spawn flags" concern):
   - `export const EFFORT_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max'] as const`
   - `export const EffortSchema = z.enum(EFFORT_LEVELS)` and `export type Effort = z.infer<typeof EffortSchema>`
   - `export const DEFAULT_EFFORT: Effort = 'xhigh'` — with a comment noting it equals Claude Code's current CLI default so behavior is unchanged for pre-existing config docs (same rationale as the `DEFAULT_MODEL` comment).

2. `packages/shared/src/schemas/global-config.ts`:
   - Add `chatEffort: EffortSchema.default(DEFAULT_EFFORT)` to `GlobalConfigSchema`, and `chatEffort: EffortSchema.optional()` to the update schema. Old singleton docs missing the field backfill via the zod default in `getConfig`, matching how the T-090 model fields backfill.

3. `packages/shared/src/schemas/thread.ts`:
   - Add `effort: EffortSchema.nullable().default(null)` to the thread schema — per-thread override; null → use `GlobalConfig.chatEffort`. Mirrors the existing `model` field exactly.
   - Add `UpdateThreadEffortSchema = z.object({ effort: EffortSchema })` (+ inferred type) for the new route.

### API

4. `packages/api/src/claude-runner.ts` — `buildClaudeArgs` gains a required `effort: Effort` param and appends `'--effort', effort` to the args (next to `--model`). `runClaude`'s options and the recovery-spawn path inside it carry `effort` through (the recovery `buildClaudeArgs` call must pass the same effort). Do NOT touch `summarizeMessages`, `generateProposals`, `draftTicketFromProposal`, or `probeAvailableModels`.

5. `packages/api/src/routes/chat.ts` — add `resolveChatEffort({ thread, config })` next to `resolveChatModel`, returning `thread.effort ?? config.chatEffort`, and pass the resolved effort into `runClaude`.

6. `packages/api/src/routes/threads.ts`:
   - New route `PUT /api/threads/:id/effort`, parsing the body with `UpdateThreadEffortSchema` and setting `effort` + `updatedAt`. Like the model route, do NOT reset `claudeSessionId` — the next `--resume` turn simply runs at the new effort.
   - Thread creation: `effort` starts as `null` (schema default). No creation-form input — out of scope.
   - The compress flow carries the `model` override onto the rebuilt thread (around `threads.ts:155`); carry `effort` the same way so a downshifted thread stays downshifted post-compress.

### App

7. `packages/app/src/api.ts` — add `threadsApi.updateEffort(threadId, effort)` calling the new route, mirroring `updateModel`.

8. New `packages/app/src/components/thread-effort-control.tsx` — a compact control in the thread header next to `ThreadModelControl`, following its shape: collapsed state is a small ghost text button showing the effective effort (e.g. `effort: xhigh`); tapping it opens the picker. Unlike the model (free-text, probed list), effort is a fixed 5-value enum — use a shadcn select/dropdown listing `EFFORT_LEVELS`, no dialog, no probe, no free text. Picking a value fires the mutation immediately (no separate Save button needed for a single select — but the control MUST show a pending state while saving and surface errors, per FRONTEND.md feedback rules), then invalidates the `['thread', threadId]` query.

9. Render `ThreadEffortControl` in the thread header wherever `ThreadModelControl` is rendered, passing the effective effort (`thread.effort ?? config.chatEffort` — reuse however the effective model reaches that spot).

10. `packages/app/src/components/global-settings.tsx` — add a "Chat effort" field next to the existing chat model field: a shadcn select over `EFFORT_LEVELS`, saved through the same global-config update path as the model fields.

### Tests

- `buildClaudeArgs` includes `--effort <level>` for a given effort (extend `claude-runner.test.ts`).
- `resolveChatEffort`: returns the thread override when set; falls back to `config.chatEffort` when null.
- `PUT /api/threads/:id/effort`: accepts each valid level; rejects an invalid value (zod 400).
- Global config: a doc missing `chatEffort` parses with the `xhigh` default.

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

- The thread header shows an effort control next to the model control, displaying `xhigh` by default on a fresh thread.
- User can tap the effort control, pick a different level (e.g. `low`), see a saving indicator, and the header then shows the new level; reloading the page shows it persisted.
- In global settings, user can change the "Chat effort" default and save; a NEW thread (no override) shows the new default in its header, while a thread with an explicit override keeps its own value.

## Changes

**Shared** — `packages/shared/src/models.ts`: `EFFORT_LEVELS`, `EffortSchema`, `Effort`, `DEFAULT_EFFORT = 'xhigh'` (commented as Claude Code's current CLI default). `schemas/global-config.ts`: `chatEffort` on `GlobalConfigSchema` (default `DEFAULT_EFFORT`) + optional on the update schema. `schemas/thread.ts`: `effort: EffortSchema.nullable().default(null)` on `ThreadSchema`, new `UpdateThreadEffortSchema` + inferred type.

**API** — `claude-runner.ts`: `buildClaudeArgs` takes required `effort` and emits `--effort <level>` next to `--model`; `runClaude` carries it through, including the recovery re-spawn. Summarize/proposals/draft-ticket/probe untouched. `routes/chat.ts`: `resolveChatEffort({ thread, config })` = `thread.effort ?? config.chatEffort`, resolved per message and passed to `runClaude`. `routes/threads.ts`: `PUT /api/threads/:id/effort` (Zod-parsed, no session reset), creation sets `effort: null`, compress carries the override onto the rebuilt thread.

**App** — `api.ts`: `threadsApi.updateEffort`. New `components/thread-effort-control.tsx`: ghost-text select over `EFFORT_LEVELS` in the thread header (native select — the app has no shadcn select component and hand-rolls its controls; a fixed 5-value enum didn't justify a new radix dep); picking saves immediately with a "Saving…" pending indicator and inline error. Rendered in `message-panel.tsx` next to `ThreadModelControl` (effective effort = `thread.effort ?? config.chatEffort ?? DEFAULT_EFFORT`). `global-settings.tsx`: "Chat effort (default)" select next to the chat model field, saved through the same config update path.

**Tests** — `claude-runner.test.ts` (`--effort` emitted), `routes/chat.test.ts` (`resolveChatEffort` override/fallback), `routes/threads.test.ts` (schema backfill; PUT /effort accepts all 5 levels, rejects invalid leaving the field unchanged, 404s), `routes/global-config.test.ts` (missing `chatEffort` backfills to `xhigh`; invalid value rejected). API suite 202/202, `pnpm -r exec tsc --noEmit` clean.

**Docs** — all four updated: PRODUCT.md (What's Built: effort selection sentence), PRODUCT_ZOOMED.md (new `## Chat Effort (T-101)` section with the always-pass design decision), ENGINEERING.md (T-101 bullet beside the T-090/T-091 ones), ENGINEERING_ZOOMED.md (Thread + GlobalConfig data shapes, override/backfill notes).
