# T-105: Cache the model probe result in memory

## Goal
Opening the model picker currently pays a fresh `claude` haiku probe every time (~seconds of spinner per dialog open). Cache the probed model list in server memory so the first open pays the probe and every later open is instant. Add a Refresh action in the picker dialog as the escape hatch for when a new model ships mid-session.

**This deliberately reverses the T-093 "no cache" decision.** That decision is written down as an invariant in comments in three files (listed below) and in ENGINEERING_ZOOMED.md — every one of those must be rewritten, or a future agent will "restore" the old behavior.

## Design

Cache semantics, exactly:

- The cache holds the **last successful probe result** and lives for the process lifetime (a dev-server restart clears it — fine, the list changes rarely).
- `GET /api/models` — cache hit returns it immediately; cache miss runs the probe.
- `GET /api/models?refresh=1` — always runs the probe, bypassing the cache.
- Probe **success** → store in cache, return `{ models, source: 'probe' }`.
- Probe **failure** → the cache is never written and never cleared. If a cached list exists (only possible on refresh), return it with `source: 'cache'`; otherwise return the static fallback with `source: 'fallback'` as today. A transient failure must not stick until restart: the next non-refresh request re-probes because the cache is still empty.
- `source` becomes a three-value enum: `'probe'` (live answer this request), `'cache'` (served from memory), `'fallback'` (static list). The cache fast path returns `'cache'`.

## Work

### 1. API — `packages/api/src/routes/models.ts`
- Hold the cache in the `registerModelRoutes` closure (not module scope — keeps test instances isolated, matching the existing injectable `probe` seam).
- Zod-parse the querystring: `refresh` present/`'1'` → bypass cache.
- Update `ModelsResponse` to `source: 'probe' | 'cache' | 'fallback'` and implement the semantics above.
- Rewrite the route's header comment — it currently states the no-cache invariant ("Ask Claude for the live list on every call (no cache …)"). It must now state the cache semantics instead.

### 2. Probe comment — `packages/api/src/claude-runner.ts` (~line 600)
`probeAvailableModels` says "No cache — every call spawns fresh (see GET /api/models)." Update to: the route owns a process-lifetime cache; this function itself stays cache-free. No behavior change here.

### 3. UI — `packages/app/src/components/model-combobox.tsx` and `packages/app/src/api.ts`
- `modelsApi.list` takes named options: `list: ({ refresh }: { refresh?: boolean } = {}) => …`, appending `?refresh=1` when set. Update the `ModelsResponse` type and its comment in api.ts.
- The dialog's existing query stays (fetch on open, react-query). Its comment currently says "nothing is cached … matching 'don't keep options cached'" — rewrite to match reality: the server caches, so re-fetch-on-open is cheap and keeps tabs converged.
- Add a **Refresh** action in the dialog (ghost/text button per FRONTEND.md hierarchy — the list items are the main affordance). Per FRONTEND.md feedback rules: disabled + spinner while re-probing, list updates in place when done. Suggested wiring: a `useMutation` calling `modelsApi.list({ refresh: true })` that `setQueryData(['models'], result)` on success — but any react-query wiring that keeps `['models']` as the single source is fine.
- If a refresh comes back `source: 'cache'` (probe failed, kept last known list), show a small note like the existing fallback note: "Couldn't refresh — showing the last fetched list." The existing fallback note keys off `source === 'fallback'` and is unchanged.

### 4. Tests — `packages/api/src/routes/models.test.ts`
Extend the existing pattern (injected probe, count invocations):
- Two sequential GETs → probe called once; second response is `source: 'cache'` with the same list.
- Probe failure is not cached → GET (fails, `fallback`) then GET (probe succeeds) → probe called twice.
- `?refresh=1` with a warm cache → probe called again; new list replaces the cached one.
- `?refresh=1` where the probe fails with a warm cache → `source: 'cache'`, previous list intact.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

Update these files when your ticket changes how something works — a state machine, a business rule, data shape, or a non-obvious constraint. The test: would someone reading the docs now have an accurate mental model of what you just built? If not, fix it.

If nothing needed updating, say why. (ENGINEERING_ZOOMED.md ~lines 235–253 documents the T-093 no-cache design explicitly — "no cache … each dialog-open pays one cheap probe" and the combobox's `staleTime: 0` rationale. That section must be updated to the new cache semantics.)

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement.
     Do not write test files, test utilities, or test infrastructure based on this section.
     These flows will be verified by a separate gstack QA agent after your implementation is complete. -->

- Open the model picker dialog (chevron next to any model field): the live model list loads. Close and reopen it: the list appears immediately, with no "Asking Claude…" wait.
- The dialog has a Refresh action; clicking it shows a busy state and then an up-to-date list.
- Typing/pasting an arbitrary model id in the text field still works — the picker remains optional.

## Changes

**All four doc files needed updating** — the T-093 no-cache decision was written down as
an invariant in every one of them, which is exactly the trap this ticket warned about.

- **PRODUCT.md** — the model-picker sentence claimed "no caching". Rewritten: the server
  remembers the answer for the process lifetime, only the first open of a session waits,
  Refresh re-asks, and a failed probe now falls back to the *last fetched list* before it
  falls back to the static one.
- **PRODUCT_ZOOMED.md** — the picker section stated "**no caching** and no background
  refresh (each open re-asks)". Rewritten to the new semantics, keeping the true half
  (there is still no background refresh; the dialog re-asks the *endpoint* on each open,
  which is a cache hit after the first). Documents the three-value `source` enum, the
  Refresh escape hatch, "a failed probe never discards a cached list", and that a restart
  clears the cache.
- **ENGINEERING.md** — the "Live model picker (T-093)" bullet asserted "deliberately **no
  cache** — each dialog-open pays one cheap probe (accepted cost for zero moving parts)".
  Rewritten to name T-105 as the reversal, give the enum, and state the
  never-write-never-clear-on-failure rule and the Refresh mutation wiring.
- **ENGINEERING_ZOOMED.md** (~lines 235–253, as the ticket flagged) — same invariant, plus
  the `staleTime: 0` rationale. Split into a dedicated **"Model-probe cache (T-105)"**
  subsection spelling out the three cache branches, why the cache is closure-scoped rather
  than module-scoped, and why `staleTime: 0` is *kept* but now earns its keep for a
  different reason (cheap server-side hit, keeps a long-lived tab converged).
