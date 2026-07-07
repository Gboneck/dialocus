# T-093: Model picker — editable field + a dialog that asks Claude for the list on open

## Goal

Replace the model picker built in T-090. Today it's a native `<datalist>` seeded from a
hand-maintained constant (`MODEL_SUGGESTIONS`). Two problems: the native `<datalist>` has no usable
affordance on mobile Chrome (this app's primary environment — the picker reads as broken), and the
list is a static hand-list that goes stale.

New design, one component used everywhere the model is chosen:

- The value is an **always-editable plain-text field** — you can type or **paste** any model id
  (e.g. copy a new id from a changelog). Free text is the source of truth; it's passed straight to
  `--model`.
- Next to it, a **dropdown affordance** (chevron button). Clicking it opens a **dialog** listing the
  models. Picking one fills the field and closes the dialog.
- The list is **fetched live by asking Claude**, and **only when the dialog opens** — no fetch on
  page load, **no caching**, no background refresh. Opening the picker is the one and only trigger.
- If that fetch fails (model unavailable, offline, malformed output), the dialog falls back to a
  **static list** so you can always pick something. The fallback exists precisely for "the model got
  taken down" — it is a safety net, not the primary source.

This supersedes and absorbs the previously-queued T-092 (mobile-friendly combobox) — the dialog is
inherently tappable, so that ticket is removed and its intent lives here.

## Work

### 1. Backend: ask Claude for the list (no cache)

**Probe function** in `packages/api/src/claude-runner.ts`, reusing the existing one-shot
`collectAssistantText({ args, cwd, label })` helper (same shape as `generateProposals`):

```
export async function probeAvailableModels({ cwd }): Promise<string[]>
```

- Prompt (verbatim intent):
  `what models do you have access to? return text as json list of string. your response should only be valid json`
- Spawn: `claude --model haiku -p <prompt> --output-format stream-json --verbose
  --permission-mode bypassPermissions --disallowedTools AskUserQuestion` with **no** file tools
  (pure knowledge — grant nothing). Hardcode the cheap `haiku` probe model; it's infra, not a
  user-facing choice. Give it a ~30s internal timeout.
- Parse: extract first `[` … last `]` (same as `generateProposals`), `JSON.parse`, validate with
  `z.array(z.string().min(1)).min(1)`, dedupe, return in order. On timeout / spawn error / parse
  failure / empty array → **throw** (the route owns the fallback).

**Route** — `packages/api/src/routes/models.ts`, registered in `index.ts`:

- `GET /api/models` → try `probeAvailableModels({ cwd: dialocusRoot() })` (reuse the same repo-root
  resolution `routes/server.ts` uses; the probe touches no files but needs a valid cwd).
  - success → `{ models: string[], source: 'probe' }`
  - any failure → `{ models: [...MODEL_SUGGESTIONS], source: 'fallback' }` (import the fallback from
    `@dialocus/shared`). The endpoint therefore **never errors the UI** — worst case it returns the
    static list flagged as fallback.
- **No caching**: every call spawns a fresh probe. Do not add a catalog collection, TTL, or
  singleton. Each dialog-open pays one cheap haiku call — an accepted, deliberate cost for zero
  moving parts.

### 2. Keep the static fallback list

Keep `MODEL_SUGGESTIONS` in `packages/shared/src/models.ts` — it is now **only** the fallback the
route returns when the probe fails. Update its comment to say so. Add `claude-fable-5` so the
fallback matches what the probe returns; drop the bare aliases if you like (the probe returns full
ids), but keeping them is harmless. `DEFAULT_MODEL` is unchanged.

### 3. Frontend: rewrite `ModelCombobox` as field + dialog

Rewrite `packages/app/src/components/model-combobox.tsx` in place, preserving its props
(`value`, `onChange`, `placeholder`, `disabled`, `className`) so all T-090 call sites (Global
Settings ×4, new-thread form, thread header) keep working unchanged:

- **Field row:** a text `<input>` bound to `value`/`onChange` (always editable — typing and paste
  both work), styled like the existing dark inputs
  (`bg-transparent border border-gray-600 rounded-md px-3 py-2 text-sm …`), plus a trailing
  **chevron button** (lucide `ChevronDown`) as the dropdown affordance. Respect `disabled`.
- **Dialog:** reuse `components/ui/dialog.tsx` (Radix). The chevron opens it. **Fetch on open only:**
  a react-query `useQuery({ queryKey: ['models'], queryFn: modelsApi.list, enabled: open,
  staleTime: 0, refetchOnMount: 'always' })` so nothing fires until the dialog is open and each open
  re-asks (no cached reuse — matches "don't keep options cached").
  - **Loading:** show a spinner / "Asking Claude which models are available…" while the probe runs.
  - **Loaded:** render `models` as a vertical list of tappable rows (comfortable ≥40px tap targets);
    tapping a row calls `onChange(model)` and closes the dialog. Highlight the row equal to the
    current `value`.
  - **`source: 'fallback'`:** show a muted one-liner above the list, e.g. "Couldn't reach the live
    model list — showing defaults." Still fully selectable.
- The dialog is **only for picking**; the field itself remains the way to enter a custom/pasted id.
  Closing the dialog (X, overlay, Escape) leaves the field untouched.

Add `modelsApi.list()` (`GET /api/models`) to `packages/app/src/api.ts`. Delete the old
`<datalist>` machinery.

### 4. Tests

- **Probe parse** (unit, no subprocess): extract the extract/validate step and test that it pulls the
  array out of `…prose [ "claude-opus-4-8", "claude-sonnet-5" ] …`, dedupes, and **throws** on
  malformed/empty output.
- **Route**: `GET /api/models` returns `source: 'probe'` with the probed list on success, and
  `source: 'fallback'` with `MODEL_SUGGESTIONS` when the probe throws (inject a failing probe seam).
- Don't unit-test dialog layout; the browser QA covers it.

## Doc Changes

**PRODUCT.md** — The model picker: an editable/pasteable field plus a dialog (opened from the
dropdown) that asks Claude for the current model list on demand; a static fallback covers probe
failure. Update the T-090 "free-text combobox / datalist" description accordingly.

**PRODUCT_ZOOMED.md** — Record: the list is fetched only when the dialog opens (no cache, no
background refresh); `GET /api/models` returns `{ models, source }`; `source: 'fallback'` = the
probe failed and the static `MODEL_SUGGESTIONS` was returned; the field is the free-text source of
truth.

**ENGINEERING.md** — Add `probeAvailableModels` (one-shot `claude -p`, haiku, no tools) and the
`GET /api/models` route with its never-throw fallback contract; note there is deliberately no cache.

**ENGINEERING_ZOOMED.md** — Document the prompt, JSON-array extraction + zod validation, the throw→
route-fallback flow, and the frontend `enabled: open` / `staleTime: 0` fetch-on-open pattern. If the
T-090 docs describe a `<datalist>`, correct them.

## QA Flows

- On mobile width (and ideally Android Chrome), open Global Settings → Models. Each model field is
  editable; tapping its chevron opens a dialog that shows a loading state, then a tappable model
  list; picking one fills the field. No request fires until the chevron is tapped.
- Type/paste a model id not in the list (e.g. a fresh `claude-…` id) directly into the field — it is
  accepted and saved without opening the dialog.
- New-thread form and thread-header pickers behave identically; the thread-header pick still persists
  via `PUT /api/threads/:id/model`.
- Simulate probe failure (offline): the dialog shows the fallback list with the "showing defaults"
  note and remains usable; nothing errors.

## Changes

**Backend probe.** Added `probeAvailableModels({ cwd })` to `packages/api/src/claude-runner.ts`:
a one-shot `claude --model haiku -p '<prompt>'` (verbatim prompt from the ticket) with
`--permission-mode bypassPermissions --disallowedTools AskUserQuestion` and **no file tools**,
reusing `collectAssistantText`. That helper gained an optional `timeoutMs` (kills the child and
rejects if it doesn't close in time; cleared on close/error); the probe passes ~30s. Parsing is
factored into the exported, subprocess-free `parseProbedModels(text)` — extract first `[`…last `]`,
`JSON.parse`, validate with `z.array(z.string().min(1)).min(1)`, dedupe preserving order, and
**throw** on missing/malformed/empty/non-string arrays.

**Route.** New `packages/api/src/routes/models.ts` — `GET /api/models` returns
`{ models, source: 'probe' }` on success and `{ models: [...MODEL_SUGGESTIONS], source: 'fallback' }`
on any probe throw (logged, never errors the UI). Takes an injectable `probe` seam for testing;
resolves `cwd` from `dialocusRoot()` (now **exported** from `routes/server.ts`). Registered in
`index.ts`. No cache — every call spawns fresh.

**Fallback list.** `packages/shared/src/models.ts`: `MODEL_SUGGESTIONS` is now documented as the
probe-failure fallback only; added `claude-fable-5`. `DEFAULT_MODEL` unchanged.

**Frontend.** Rewrote `packages/app/src/components/model-combobox.tsx` (props preserved) as an
always-editable text field + trailing chevron button that opens a Radix dialog. The dialog fetches
with `useQuery({ queryKey: ['models'], queryFn: modelsApi.list, enabled: open, staleTime: 0,
refetchOnMount: 'always' })` — nothing fires until open, every open re-asks. Shows a spinner while
probing, a tappable ≥40px-row list when loaded (current value highlighted), and a muted "showing
defaults" note when `source === 'fallback'` (or the query errored). Added `modelsApi.list()` to
`packages/app/src/api.ts`; deleted the old `<datalist>` machinery.

**Tests.** `packages/api/src/probe-models.test.ts` (parse: prose extraction, bare array, dedupe,
throw on missing/empty/non-string/malformed) and `packages/api/src/routes/models.test.ts` (route
`probe`/`fallback` paths via injected seam). All pass; `pnpm -r typecheck` is clean.

**Docs.** PRODUCT.md, PRODUCT_ZOOMED.md (Model Selection), ENGINEERING.md, ENGINEERING_ZOOMED.md
updated to describe the field+dialog picker, `GET /api/models` never-throw fallback contract, and
the deliberate no-cache / fetch-on-open design; corrected the prior `<datalist>` descriptions.

**Note:** T-092 (mobile combobox) was already absent from the queue — this ticket absorbed it.
