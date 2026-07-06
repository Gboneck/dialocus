# T-090: Configurable model — per spawn task (global) + per thread

## Goal

Today every `claude` spawn is hardcoded to `--model claude-opus-4-8` in four places in
`packages/api/src/claude-runner.ts`. There is no way to run a cheaper model for a throwaway
thread, or to pin background jobs (summarization especially) to something cheap. This ticket makes
the model configurable:

- **Four global model defaults**, one per spawn task: interactive **chat**, thread **summarize**,
  next-steps **proposal** generation, and **ticket drafting**. Each lives in `GlobalConfig`.
- **A per-thread chat model override.** A thread may carry its own model; when set it wins over the
  global chat default for every turn in that thread. When unset it falls back to the global chat
  default. It is chosen at thread creation and **editable afterward** (unlike `mode`, which is
  immutable — there is no correctness reason to freeze the model, and downshifting mid-thread is the
  point of per-thread control).

There is no way to enumerate available models from the `claude` CLI (`--model` takes an alias like
`opus`/`sonnet`/`fable` or a full id such as `claude-opus-4-8`, and there is no `claude models`
subcommand). So the UI is a **free-text combobox** seeded with known suggestions, not a closed
dropdown. Any string the user types is accepted and passed straight to `--model`.

Non-goal: "Fast mode" is a Claude Code *harness* toggle, not a `--model` value, so it is out of
scope here. Provider switching (a different vendor entirely) also remains unbuilt and is unrelated.

## Work

### 1. Shared: one source of truth for the model list (`packages/shared`)

Add a small module (e.g. `packages/shared/src/models.ts`, exported from the package index):

```typescript
export const DEFAULT_MODEL = 'claude-opus-4-8'

// Suggestions only — the field accepts any free-text string. Aliases resolve to the latest of
// that tier; full ids pin an exact version. Keep this list short and current.
export const MODEL_SUGGESTIONS = [
  'claude-opus-4-8',
  'claude-sonnet-5',
  'claude-haiku-4-5-20251001',
  'opus',
  'sonnet',
  'haiku',
] as const
```

`DEFAULT_MODEL` must equal the current hardcoded value so behavior is unchanged until someone edits
a setting.

### 2. Schemas

**`GlobalConfigSchema`** (`packages/shared/src/schemas/global-config.ts`) — add four fields, each a
non-empty string defaulting to `DEFAULT_MODEL` (empty string is invalid — `--model ''` would break
the spawn):

```typescript
chatModel: z.string().min(1).default(DEFAULT_MODEL),
summarizeModel: z.string().min(1).default(DEFAULT_MODEL),
proposalModel: z.string().min(1).default(DEFAULT_MODEL),
draftTicketModel: z.string().min(1).default(DEFAULT_MODEL),
```

Add the same four to `UpdateGlobalConfigSchema` as `z.string().min(1).optional()`. The `getConfig`
reader already backfills defaults for docs persisted before these fields existed (see its comment),
so old singletons come back fully populated — no migration needed.

**`ThreadSchema`** (`packages/shared/src/schemas/thread.ts`) — add:

```typescript
// Per-thread chat model override. Null → use GlobalConfig.chatModel. Editable after creation.
model: z.string().min(1).nullable().default(null),
```

Add `model: z.string().min(1).optional()` to `CreateThreadSchema`. Add a new
`UpdateThreadModelSchema = z.object({ model: z.string().min(1) })` for the edit endpoint below.

### 3. Runner takes `model` as a parameter — never reads config (IoC)

In `packages/api/src/claude-runner.ts`, remove all four `'--model', 'claude-opus-4-8'` literals
(lines ~60, ~336, ~506, ~552) and thread the model through as an argument. The runner does not own
"which model" — the caller decides and passes it in (STANDARDS → Inversion of Control).

- `buildClaudeArgs({ ..., model })` and `runClaude({ ..., model })`: use `'--model', model`. The
  session-recovery re-spawn (line ~217) must reuse the **same** model.
- `summarizeMessages({ messages, cwd, model })`
- `generateProposals({ cwd, deficit, existingTitles, model })`
- `draftTicketFromProposal({ ..., model })`

### 4. Routes resolve the model and pass it in

Each caller imports `getConfig` from `./global-config.js` (already exported) and resolves:

- **`routes/chat.ts`** (POST `/api/threads/:id/messages`): resolve
  `const model = (thread.model as string | null) ?? config.chatModel` and pass to `runClaude`.
- **`routes/threads.ts`** (compression/summarize, ~line 123): pass `config.summarizeModel` to
  `summarizeMessages`.
- **`routes/proposals.ts`**: pass `config.proposalModel` to `generateProposals` (~line 94) and
  `config.draftTicketModel` to `draftTicketFromProposal` (~line 186).

**New endpoint to edit a thread's model** (there is no thread-update route today). Add to
`routes/threads.ts`:

```
PUT /api/threads/:id/model   body: { model }  → parse with UpdateThreadModelSchema,
    $set thread.model + updatedAt, return the updated thread (404 if the thread doesn't exist).
```

Setting the model does **not** reset `claudeSessionId` — the next `--resume` turn simply runs under
the new model.

### 5. Frontend (`packages/app`)

**`ModelCombobox` component** — a reusable free-text combobox: a text `<input>` with an attached
`<datalist>` populated from `MODEL_SUGGESTIONS`, styled to match the existing raw Tailwind inputs in
`global-settings.tsx` (`bg-transparent border border-gray-600 rounded-md px-3 py-2 text-sm ...`).
Props: `value`, `onChange`, optional `placeholder`. Free text is accepted; suggestions are hints.

> Note on FRONTEND.md "use shadcn for non-divs": this repo has **no** shadcn/Select/Combobox
> installed (only a hand-rolled `ui/dialog.tsx`); the whole settings surface uses raw styled
> inputs. A native `<input list>`+`<datalist>` is the convention-matching, zero-dependency combobox
> and is the intended approach here. Do not pull in a component library for this.

Wire it in three places, each with real feedback (FRONTEND.md → every action must have feedback):

1. **Global Settings** (`components/global-settings.tsx`): a new **"Models"** `<section>` (same
   `<h2>` heading pattern as "Bootstrap"/"Tools") with four labeled comboboxes — *Chat (default)*,
   *Summarize*, *Proposals*, *Draft ticket* — hydrated from the config query and saved through the
   existing config update mutation (which already provides save state/feedback). A one-line helper
   under the heading: "Chat is the per-thread default; a thread can override it. Aliases like `opus`
   resolve to the latest of that tier; full ids pin a version."

2. **New Thread form** (`components/thread-setup-form.tsx`): add a **Model** combobox below the mode
   selector, pre-filled with the global `chatModel` (fetch it from the config query; fall back to
   `DEFAULT_MODEL` while loading). Include the trimmed value in the `threadsApi.create` payload
   (omit if it equals the global default, so the thread stays on `null` and keeps tracking the
   global default — up to the implementer, but prefer omitting to avoid pinning silently).

3. **Thread header** (in `components/message-panel.tsx`): show the thread's effective model and let
   the user change it inline via the combobox → calls the new `PUT /api/threads/:id/model`,
   invalidating the thread query on success (loading/disabled state while pending, error surfaced).
   Keep it compact and unobtrusive — this is a secondary control, not a primary action.

Add the `PUT /api/threads/:id/model` call and the `configApi`/`threadsApi` create-payload change to
`packages/app/src/api.ts` as needed.

### 6. Tests (STANDARDS → tests are the spec)

- **Schema**: a pre-existing config/thread doc missing the new fields parses to the defaults
  (`chatModel === DEFAULT_MODEL`, `thread.model === null`). Empty-string model is rejected.
- **Chat model resolution** (route or a small extracted helper): thread with `model` set uses it;
  thread with `model === null` uses `config.chatModel`. Prefer testing a pure resolver
  (`resolveChatModel({ thread, config })`) so it doesn't require a live spawn.
- **`PUT /api/threads/:id/model`**: updates the field and returns the thread; 404 for a missing
  thread; rejects empty string.
- **Runner**: `buildClaudeArgs({ model })` emits `--model <model>` (assert the arg pair) — the
  cheapest guard that the value is actually threaded through.
- Don't unit-test the combobox layout; a browser check covers the UI (see QA Flows).

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the
following files. Then fill in the `## Changes` section at the bottom of this ticket before closing
it.

**PRODUCT.md** — In "What's Built", note that the model is configurable: a global default per spawn
task (chat / summarize / proposals / draft-ticket) plus a per-thread chat override, editable after
creation. Leave "provider switching" under "What's Not Built" (this is model selection within
Claude, not a provider swap).

**PRODUCT_ZOOMED.md** — Add the resolution rule (`thread.model ?? GlobalConfig.chatModel`), that the
override is editable mid-thread and does not reset the session, and that models are free-text
(aliases or full ids), with `DEFAULT_MODEL = claude-opus-4-8` preserving prior behavior.

**ENGINEERING.md** — Note that `claude-runner` spawn functions now take `model` as a parameter and
that routes resolve it from `GlobalConfig`/thread (the runner never reads config — IoC).

**ENGINEERING_ZOOMED.md** — Document the four `GlobalConfig` model fields, the `Thread.model` field,
the shared `DEFAULT_MODEL`/`MODEL_SUGGESTIONS` source of truth, and the `PUT /api/threads/:id/model`
endpoint.

If nothing needed updating, say why.

## QA Flows

- In Global Settings → Models, change the Summarize model to `claude-haiku-4-5-20251001`, save, and
  confirm the value persists across a reload.
- Create a new thread; the Model field is pre-filled with the global chat default. Type a free-text
  model (e.g. `sonnet`) and create the thread.
- In an existing thread, change the model from the thread header; the control shows a pending state,
  then settles on the new value. Send a message and confirm the turn still streams a response.
- Leave a thread's model unset (default) and change the global Chat default; a new turn in that
  thread uses the new default.

## Changes

**Code:**
- `packages/shared/src/models.ts` (new) — `DEFAULT_MODEL` + `MODEL_SUGGESTIONS`, exported from `index.ts`.
- `packages/shared/src/schemas/global-config.ts` — four `*Model` fields on `GlobalConfigSchema` (min(1), default `DEFAULT_MODEL`) + optional on `UpdateGlobalConfigSchema`.
- `packages/shared/src/schemas/thread.ts` — `model` on `ThreadSchema` (min(1) nullable, default null), optional on `CreateThreadSchema`, new `UpdateThreadModelSchema`.
- `packages/api/src/claude-runner.ts` — removed all four `'--model','claude-opus-4-8'` literals; `buildClaudeArgs`/`runClaude`/`summarizeMessages`/`generateProposals`/`draftTicketFromProposal` now take `model`; recovery re-spawn reuses it. `buildClaudeArgs` exported for testing.
- `packages/api/src/routes/chat.ts` — new pure `resolveChatModel({ thread, config })`; resolves + passes `model` to `runClaude`.
- `packages/api/src/routes/threads.ts` — create stores `model`; compress passes `config.summarizeModel` (and carries the override forward); new `PUT /api/threads/:id/model`.
- `packages/api/src/routes/proposals.ts` — pass `config.proposalModel` / `config.draftTicketModel`.
- `packages/app/src/components/model-combobox.tsx` (new) — free-text `<input list>`+`<datalist>` combobox.
- `packages/app/src/components/thread-model-control.tsx` (new) — compact inline model editor for the thread header.
- `packages/app/src/components/global-settings.tsx` — new **Models** section (four comboboxes).
- `packages/app/src/components/thread-setup-form.tsx` — Model combobox pre-filled with the global chat default (omitted from payload when unchanged).
- `packages/app/src/components/message-panel.tsx` — thread header shows effective model + inline editor.
- `packages/app/src/api.ts` — `threadsApi.updateModel`.

**Tests:** `claude-runner.test.ts` (buildClaudeArgs `--model`), `routes/chat.test.ts` (resolveChatModel), `routes/threads.test.ts` (thread schema defaults/empty-reject + `PUT /model` 200/404/reject), `routes/global-config.test.ts` (model default backfill + empty-reject). API suite 141/142 pass (the lone failure is the pre-existing environmental `transcribe` "OPENAI_API_KEY unset" case — this shell has the key set).

**Docs:** PRODUCT.md (What's Built — configurable model; provider switching stays under What's Not Built), PRODUCT_ZOOMED.md (new `## Model Selection`), ENGINEERING.md (new Configurable-model bullet + Global Config bullet), ENGINEERING_ZOOMED.md (Thread/Global Config data-model fields).
