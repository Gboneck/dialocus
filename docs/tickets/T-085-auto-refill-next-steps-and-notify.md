# T-085: Auto-refill Next Steps on consumption + notify on generation

## Goal

Make the Next Steps pool **self-healing** and make new next steps **announce themselves**.

Today (T-069) the pool only refills when Neal manually clicks "Generate proposals". This
ticket closes two gaps:

1. **Auto-refill on consumption.** Whenever a next step leaves the pool — either drafted into
   a ticket (`draft-ticket`) **or** dismissed — automatically generate a replacement so the
   pool trends back toward `MAX_PROPOSALS` (3). Neal should never have to remember to top it up.
2. **Notify on generation.** Whenever a new next step is generated (by any path — auto-refill
   or the manual button), fire a **foreground OS notification** so Neal hears about it when he's
   walked away from the screen.

### Why this is (almost) a frontend-only ticket

The notification is a **foreground** notification (T-082's mechanism: the running page calls
`new Notification()` when `document.hidden`). Only live page JS can fire it, and there is **no
global server→client channel** in this app (the only stream is the per-thread chat WS). So the
client must be the thing that *initiates* the refill — that's the only way it knows when
generation finished and can raise the notification.

The existing `POST /api/projects/:id/proposals/refill` endpoint already does exactly what we
need: idempotent, computes `deficit = MAX_PROPOSALS - count`, generates that many, returns
`{ generated, proposals }`, and no-ops (`generated: 0`) when the pool is full. **Do not change
it.** Auto-refill is just "call `refill` after a consumption event, and notify if it produced
anything." The whole feature is client orchestration around that endpoint.

**Scheduler is still out of scope** — these refills are triggered by Neal's own draft/dismiss
actions, not a timer.

## Work

### 1. New hook — `packages/app/src/hooks/use-generate-next-steps.ts`

Per FRONTEND.md ("put logic in hooks; components stay thin") and STANDARDS ("test the hooks"),
encapsulate the refill+notify behavior in one hook so all three call sites share identical
logic. This is the single owner of "generate next steps and announce the result."

Suggested surface:

```ts
function useGenerateNextSteps(projectId: string): {
  // Trigger a refill cycle (tops the pool toward MAX_PROPOSALS). Safe to call when
  // already full — the server no-ops and no notification fires.
  generate: () => void
  // For the manual "Generate proposals" button's spinner.
  isGenerating: boolean
  // Non-benign errors only (see 409 handling below), for the manual button's inline message.
  error: Error | null
}
```

Behavior contract:
- Wraps a TanStack **mutation** over `proposalsApi.refill(projectId)`.
- **On success**, always `invalidateQueries({ queryKey: ['proposals', projectId] })` (FRONTEND:
  every action needs feedback / cache reflects new state).
- **On success with `generated >= 1`**, fire a notification (see below). On `generated === 0`
  (pool already full / nothing produced), fire **nothing**.
- **409 is benign.** `refill` returns `409` when a refill is already in flight (the server's
  `proposalsBusy` lock). That just means generation is already happening — swallow it silently
  (do not surface via `error`, at most `console.debug`). The pool still gets topped up by the
  in-flight call. Treat a `400` ("Next Steps not enabled" — possible if the feature was disabled
  after a proposal was promoted) the same benign way: no error surface, no notification.
  (`fetchJSON` throws on non-2xx; distinguish these from real errors — see note below.)
- **Other errors** (e.g. the generation agent failed, 500) surface via `error` so the manual
  button can show them. Auto-refill side-effects never block the UI on these — they're
  fire-and-forget; if generation genuinely fails, the pool simply stays below 3 and the next
  manual/auto action heals it. That's acceptable for a single-user app.
- **Notification** uses the existing `useTurnNotification().notifyIfBackgrounded` (no new
  Notifications code). It already no-ops unless permission is `granted` **and** `document.hidden`
  — so a focused Neal sees the list update instead, exactly like T-082.
  - `title: 'Dialocus'`
  - `tag: \`proposals-${projectId}\`` — so repeated generations for the same project replace
    rather than stack (mirrors T-082's per-thread `tag`).
  - `body`: **one notification per generation** (not per proposal).
    - `generated === 1` → name the new step: `New next step for "<projectName>": <newTitle>`.
    - `generated > 1` → `<generated> new next steps for "<projectName>"`.
  - **Getting `projectName` and `newTitle`:** read the project from the
    `['project', projectId]` query cache (already populated in both call-site contexts) for the
    name; fall back to `'this project'` if absent. For `newTitle`, diff the refill response's
    `proposals` against the pre-refill cached `['proposals', projectId]` list (capture the prior
    ids before mutating, then pick the proposal whose `id` is new). If the diff is ambiguous,
    fall back to the count form. Keep this diff small and readable.

`fetchJSON` note: confirm how it reports the HTTP status (it likely throws an `Error` whose
message is the server's `{ error }` string, or attaches `status`). Inspect it and key the
benign-vs-real decision off the **status code** if available; if only the message is exposed,
match on the known benign messages but prefer status. Don't invent a new error type.

This hook holds no render state beyond the mutation; no refs needed.

### 2. Wire auto-refill into the two consumption paths

**`packages/app/src/components/next-steps-settings.tsx`**
- Replace the component's local `refillMutation` with `useGenerateNextSteps(projectId)`. The
  manual **"Generate proposals"** button now calls `generate()`, uses `isGenerating` for its
  spinner/disabled state, and shows `error` inline (same UX as today). Keep the existing
  `atCapacity` disable.
- In `dismissMutation.onSuccess` (after invalidating proposals), **call `generate()`** so a
  dismissed slot is immediately regenerated. (Dismiss freed a slot → `deficit >= 1` → a
  replacement is produced and announced.)

**`packages/app/src/components/message-panel.tsx`**
- The thread's Draft-ticket banner already runs `draftTicketMutation`. Add
  `useGenerateNextSteps(params.projectId)` and **call `generate()` inside
  `draftTicketMutation.onSuccess`** (after the existing invalidations). The drafted proposal was
  removed → a replacement is produced and announced.
- Keep `draftTicketMutation` returning fast — drafting already spawns an agent and shows
  "Drafting…"; the **replacement generation runs as the follow-on `generate()` call**, not inside
  the draft request, so the banner's success state ("Drafted T-NNN") appears as soon as the
  ticket is written, and the new next step lands a few seconds later.

### Notes / non-goals

- **No backend change.** `refill`, `draft-ticket`, `dismiss`, `proposals.ts`, and
  `claude-runner.ts` are untouched. If you find yourself editing a route, stop — the design is
  client orchestration over the unchanged idempotent `refill`.
- **No scheduler / no closed-app push / no service-worker push / no VAPID.** Foreground only.
- **No new notification primitive** — reuse `use-turn-notification.ts` as-is.
- Permission is still requested on the first chat **send** (T-082). We deliberately do **not**
  add a second permission prompt here; if Neal has never sent a message, generation won't notify
  yet — acceptable, and avoids a mount-time/non-gesture prompt (which browsers block anyway).
- Don't reintroduce gray card panels — the subtab stays whitespace-sectioned per T-069 / FRONTEND.

### Tests

Per STANDARDS ("test the hooks"), unit-test `useGenerateNextSteps`:
- `generated >= 1` → calls `notifyIfBackgrounded` once with the right body shape (single-title
  vs count) and tag; invalidates proposals.
- `generated === 0` → invalidates proposals but does **not** notify.
- `refill` rejects with **409** (and **400 not-enabled**) → no `error` surfaced, no notify.
- `refill` rejects with a **500** → `error` surfaced, no notify.
Mock `proposalsApi.refill` and the `useTurnNotification` hook (or `Notification`). Don't unit-test
layout.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the
following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

Update these files when your ticket changes how something works — a state machine, a business rule, data shape, or a non-obvious constraint. The test: would someone reading the docs now have an accurate mental model of what you just built? If not, fix it.

Likely relevant here:
- **PRODUCT.md** — update the Next Steps sentence: the pool now **auto-refills toward 3 whenever
  a proposal is consumed (drafted into a ticket *or* dismissed)**, not only via the manual button;
  and a **foreground notification fires when a new next step is generated** (backgrounded-tab only,
  same mechanism as turn-complete). Adjust the existing "Generation only ever tops the pool back
  up to 3 … scheduling itself is not yet built" line accordingly (consumption now triggers refill;
  a *timed* scheduler is still not built). Optionally note generation as a second notification
  source alongside turn-complete.
- **PRODUCT_ZOOMED.md** — extend the proposal lifecycle: `drafted(removed)` and `dismissed` both
  trigger an auto-refill back toward 3; the notification is one-per-generation, foreground-only
  (`document.hidden` gate), tagged `proposals-<projectId>`, fired for any generation path including
  the manual button. Record the **constraint that the client orchestrates refill** (foreground-only
  delivery requires it — the server can't fire a foreground notification).
- **ENGINEERING.md / ENGINEERING_ZOOMED.md** — the `use-generate-next-steps` hook (refill+notify,
  the single owner), its three call sites (manual button, dismiss, draft-ticket), the benign-409/400
  swallow, the unchanged idempotent `refill` endpoint, and why there's no backend change.

If a file needs no change, say why.

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement.
     Do not write test files, test utilities, or test infrastructure based on this section.
     These flows will be verified by a separate gstack QA agent after your implementation is complete. -->

Verify in the browser (agent-backed generation may take several seconds):

- With Next Steps enabled and 3 proposals present, **dismiss** one. After a moment a replacement
  proposal is generated automatically, returning the list to 3 — without clicking "Generate".
- **Promote** a proposal, discuss it in the thread, and **Draft ticket**. The ticket appears in
  the Tickets subtab, the proposal disappears from Next Steps, and a replacement is generated
  automatically so Next Steps returns toward 3.
- Trigger any of the above (dismiss, draft, or the manual "Generate proposals" button), then
  **background the tab/PWA** while generation runs. When the new next step lands, an OS
  notification titled "Dialocus" appears naming the project (and the new step's title when a
  single one was generated). Clicking it focuses Dialocus.
- With the tab **focused**, generating a next step updates the list on screen and fires **no**
  notification.
- The manual "Generate proposals" button still shows a spinner while running and disables at
  capacity (3); a real generation failure shows an inline error, while rapidly triggering two
  generations does **not** surface a scary error (the second is a benign no-op).

## Changes

**Built:** The Next Steps pool is now self-healing and announces new steps. A new
`useGenerateNextSteps(projectId)` hook is the single owner of "refill the pool and
notify": it wraps a TanStack mutation over the unchanged idempotent
`proposalsApi.refill`, captures the pre-refill proposal ids from cache, always
invalidates `['proposals', projectId]` on success, and — only when `generated >= 1`
— fires one foreground notification via the existing `useTurnNotification().notifyIfBackgrounded`
(tagged `proposals-<projectId>`; names the single new step when the id-diff is
unambiguous, else the count form). 409 (already in flight) and 400 (feature disabled)
are swallowed as benign; only real failures surface via `error`. Wired into all three
generation paths: the manual "Generate proposals" button (`next-steps-settings.tsx`),
`dismissMutation.onSuccess`, and `draftTicketMutation.onSuccess` (`message-panel.tsx`)
— so consuming a proposal regenerates the freed slot. No backend change.

**Files changed:**
- `packages/app/src/hooks/use-generate-next-steps.ts` (new) — the refill+notify hook.
- `packages/app/src/hooks/generate-next-steps.ts` (pre-existing, by prior agent) — pure
  `isBenignRefillError` + `buildProposalNotification` decisions consumed by the hook.
- `packages/app/src/hooks/generate-next-steps.test.ts` (new) — unit tests for the pure decisions.
- `packages/app/src/components/next-steps-settings.tsx` — manual button + dismiss use the hook.
- `packages/app/src/components/message-panel.tsx` — draft-ticket success triggers `generate()`.
- `packages/app/src/api.ts` (by prior agent) — `fetchJSON` attaches `error.status` so callers
  distinguish benign HTTP codes from real failures.
- `packages/app/package.json` — added `test` script (`node --import tsx --test`) + `tsx` devDep.
- `packages/app/tsconfig.json` — excludes `*.test.ts` from the browser typecheck (they import `node:test`).
- `PRODUCT.md`, `PRODUCT_ZOOMED.md`, `ENGINEERING.md`, `ENGINEERING_ZOOMED.md` — documented
  auto-refill-on-consumption, the one-per-generation foreground notification, and the
  client-orchestration constraint.

**Verification:** `pnpm --filter @dialocus/app test` → 8/8 pass; `pnpm -r typecheck` → clean.
