# Handoff Notes

*Agent handoff context — most recent entries at top.*

## T-087: Git tab — commit & push, pull, diff viewer
**Date:** 2026-06-21
**Built:** Project Settings gained a dedicated **Git** tab for everyday git on an existing checkout (distinct from Overview → This machine, which is one-time setup). It shows branch/dirty/ahead/behind status, a lazy-loaded **"View changes"** colored unified diff of uncommitted working-tree changes (tracked changes inline; untracked files listed by name only — content not shown), a one-action **"Commit & push"** (stage-all → commit → push, creating the upstream if missing), and **Pull latest**. `git-ops.ts` now moves code both onto and *off* the host (creation still stays in `provisioning/github.ts`): new `getProjectDiff({ dir, run })` → `{ diff, untracked }` (read-only; `git diff HEAD`, no-HEAD-on-fresh-repo = empty diff not error; `ls-files --others --exclude-standard` for untracked paths) and `commitAndPush({ dir, message, run })` → `{ ok, committed, pushed, error? }` (split flags so "committed but push rejected" and a missing-identity commit failure are distinguishable; identity surfaced verbatim, never auto-configured). Routes: `GET /git/diff` (read-only, no busy guard) and `POST /git/commit-push` (Zod `{ message: min(1) }`, **shares the existing `gitBusy` Set** → 409, failed commit/push → 409 with git's stderr + flags).
**Files changed:** modified `packages/api/src/git-ops.ts`, `packages/api/src/routes/git.ts`, `packages/app/src/api.ts`, `packages/app/src/components/project-settings.tsx`; created `packages/app/src/components/git-tools.tsx`; docs `PRODUCT.md`, `PRODUCT_ZOOMED.md`, `ENGINEERING.md`, `ENGINEERING_ZOOMED.md`; ticket `## Changes`, `docs/tickets/queue.txt` (✅).
**Patterns/decisions:** Both new git-ops take an injectable `run` (RunFn) like the existing ones, never-throw, return git's stderr verbatim via `cliError`. Diff is read-only → **no busy guard**; commit-push **must** share `gitBusy` so it can't race clone/pull/setup/install. `GitTools` reuses the `['gitStatus', projectId]` query and adds `['gitDiff', projectId]` (enabled only when the diff is expanded, like the dev-server logs modal); on commit success it invalidates `['gitStatus']`, `['gitDiff']`, and `['project']` (the last to match `ThisMachineSettings`' `onLocalChange`, since other tabs read the now-changed tree). One primary button (Commit & push); View changes / Refresh / Pull are outline/ghost. No-checkout state points the user to Overview → This machine and renders nothing else (doesn't duplicate the clone flow).
**Gotchas:** `fetchJSON` throws on the 409 commit-push, so a partial failure (missing identity, rejected push) surfaces as the thrown Error's message verbatim — the committed/pushed flags are in the 409 body but the UI just shows the stderr string (the must-have). The diff viewer colors file-header lines (`+++`/`---`) as additions/removals along with content lines — standard and acceptable. No tests written (QA agent verifies `## QA Flows`). `tsc --noEmit` clean; API suite 106/107 — the lone failure (`transcribe.test.ts` "locked when OPENAI_API_KEY is unset") is **pre-existing/environmental** (reproduces with these changes stashed; this shell has `OPENAI_API_KEY` set), unrelated to T-087.
---

## T-086: Resolve Dialocus's own server-side secrets from its project secrets store
**Date:** 2026-06-21
**Built:** Dialocus now dogfoods its own secrets store for its own server-side AI calls. New `resolveSelfSecret({ key })` (`packages/api/src/self-secrets.ts`) looks up the project whose `slug` is `dialocus` (override: `DIALOCUS_SELF_SLUG`), reads its encrypted store, `resolveEnvironment('local')`s it, and returns the resolved value if present and non-empty — **project store wins, `process.env` is the fallback** (mirrors `resolveLaunchEnv`'s "project secrets spread last" precedence). `routes/transcribe.ts` now resolves `OPENAI_API_KEY` through this instead of reading `process.env` directly, so setting the key in the Secrets tab "just works" with no `packages/api/.env` and no restart, while a deployed instance still falls back to its injected env. Resolution stays at request time (one DB read + decrypt per transcription; low-frequency, matches the existing intent).
**Files changed:** created `packages/api/src/self-secrets.ts`, `packages/api/src/self-secrets.test.ts`; modified `packages/api/src/routes/transcribe.ts`, `packages/api/src/routes/transcribe.test.ts`; docs `ENGINEERING.md`, `ENGINEERING_ZOOMED.md`; ticket `## Changes`, `docs/tickets/queue.txt` (✅).
**Patterns/decisions:** Both collaborators are injected (`readStore = readSecretsStore`, `findSelfProject = defaultFindSelfProject`) so the resolver is unit-testable with no DB/key — same injectable-dependency shape as `resolveLaunchEnv` (`readStore = readSecretsStore`) and `routes/secrets.ts` (`gh = runGh`). Graceful-miss philosophy (a self-secret lookup must never 500 the caller): project-not-found, `SecretsLockedError`, and absent/empty value all fall back to `process.env[key]`; **non-locked** store errors still propagate (tested). One value-redacted `INFO:` line names the source actually used — never the value. No `resolveSelfEnv`/multi-key variant (STANDARDS: every function needs a caller; transcription is the only caller). `claude-runner.ts` still sources `ANTHROPIC_API_KEY` from `process.env` — deliberately out of scope; a future ticket could reuse `resolveSelfSecret` for it.
**Gotchas:** The route's default `findSelfProject` calls `getDb()`, which throws "Database not connected" if no DB is up. The previously DB-free `transcribe.test.ts` now `connectDb()`/`closeDb()`s against a throwaway `dialocus_test_transcribe` DB — empty, so no `dialocus`-slug project exists → `findSelfProject` returns null → resolution falls through to `process.env`, preserving all four original assertions (incl. no-key → 400). This couples that test to a running local Mongo (same as `server.test.ts`/`secrets.test.ts` already are). Full api suite 107/107; `pnpm -r typecheck` clean. No `packages/api/src/CLAUDE.md` exists, so none updated.
---

## T-085: Auto-refill Next Steps on consumption + notify on generation
**Date:** 2026-06-20
**Built:** The Next Steps pool is now self-healing and announces new steps via OS notification. New `useGenerateNextSteps(projectId)` hook (`packages/app/src/hooks/use-generate-next-steps.ts`) is the single owner of "refill the pool and announce the result": wraps a TanStack mutation over the *unchanged* idempotent `proposalsApi.refill`, always invalidates `['proposals', projectId]` on success, and fires exactly one foreground notification (via the existing `useTurnNotification().notifyIfBackgrounded`) when `generated >= 1`. Wired into all three generation paths — the manual "Generate proposals" button and `dismissMutation.onSuccess` in `next-steps-settings.tsx`, plus `draftTicketMutation.onSuccess` in `message-panel.tsx` — so drafting or dismissing a proposal immediately regenerates the freed slot. **Zero backend change** — the whole feature is client orchestration over the existing endpoint (a foreground notification can only be raised by live page JS).
**Files changed:** created `packages/app/src/hooks/use-generate-next-steps.ts`, `packages/app/src/hooks/generate-next-steps.test.ts`; modified `packages/app/src/components/next-steps-settings.tsx`, `packages/app/src/components/message-panel.tsx`, `packages/app/package.json` (test script + tsx devDep), `packages/app/tsconfig.json` (exclude `*.test.ts`); docs `PRODUCT.md`, `PRODUCT_ZOOMED.md`, `ENGINEERING.md`, `ENGINEERING_ZOOMED.md`; ticket `## Changes`, `docs/tickets/queue.txt` (✅). A prior agent had already created the pure-decision module `packages/app/src/hooks/generate-next-steps.ts` (`isBenignRefillError`, `buildProposalNotification`) and the `error.status` attach in `packages/app/src/api.ts` — both consumed as-is.
**Patterns/decisions:** Notify/benign decisions are pure functions in `generate-next-steps.ts`, so the "interesting behavior" is unit-tested without React/DOM (8 tests). Benign refill errors (409 already-in-flight, 400 feature-disabled) are swallowed — keyed off `error.status` (now attached by `fetchJSON`), not the message; only real failures (500) surface via the hook's `error`. Notification: one-per-generation, tagged `proposals-<projectId>`, names the single new step via a pre/post id diff (captured in `mutationFn` before awaiting refill) or falls back to the count form. Auto-refill calls `generate()` as a follow-on after the consume mutation's own invalidations, so the success state ("Drafted T-NNN") shows instantly and the replacement lands a few seconds later.
**Gotchas:** The app package uses **node's built-in test runner via tsx** (`node --import tsx --test`), NOT vitest — same as packages/api. Run with `pnpm --filter @dialocus/app test`. The browser tsconfig has `"types": []`, so test files importing `node:test` won't typecheck under `tsc`; they're excluded via `"exclude": ["src/**/*.test.ts"]` (tsx strips types + resolves node builtins at runtime). Added `tsx` to app devDeps and ran `pnpm install`. Permission is still only requested on first chat send (T-082) — no second prompt here, so generation won't notify until the user has sent ≥1 message. `pnpm -r typecheck` clean; 8/8 tests pass.
---

## T-084: Mobile composer — move action buttons below input, enlarge, add Send
**Date:** 2026-06-20
**Built:** On mobile (`< md`) the composer's action buttons now sit in a full-width row *below* the textarea instead of a cramped vertical column on its right. Each is a tall (`h-14`) equal-width (`flex-1`) thumb target with an icon stacked over a short text label (Send / Dictate ("Stop" while recording) / Attach / Compress / Stop). A new mobile-only primary **Send** button (filled blue, leftmost) calls the existing `handleSend` — the explicit equivalent of desktop's Enter-to-send, since soft keyboards make Enter unreliable. Desktop (`md`+) is unchanged: the buttons revert to the original 32px icon-only column on the right, no Send button, Enter still sends.
**Files changed:** `packages/app/src/components/composer.tsx` (import `Send`; new `BUTTON_BASE`/`ICON_SIZE`/`LABEL_CLASS` consts; responsive containers + buttons + new Send button), `ENGINEERING_ZOOMED.md` (dropped stale composer-button-size clause from the T-068 bullet, added a T-084 bullet), ticket `## Changes`, `docs/tickets/queue.txt` (✅), this entry.
**Patterns/decisions:** Pure Tailwind responsive change — no new state, props, or API. The three shared class-string consts keep all five buttons consistent across both layouts; the mobile/desktop split is entirely `md:` variants. Send disabled gating reuses `!canSend || text.trim() === ''` (so it also covers the uploading case `canSend` already handles). Button DOM order is Send, Stop, Mic, Attach, Compress — Send is `md:hidden` so the desktop column order (Stop, Mic, Attach, Compress) is identical to before.
**Gotchas:** Stop keeps its desktop `■` glyph via a `hidden md:block` span while showing a `md:hidden` `Square` icon + "Stop" label on mobile (so desktop stays pixel-identical). Labels are `text-[10px]` to fit all 5 buttons at 375px without overflow. `handleKeyDown`/Enter-to-send was deliberately left untouched. `tsc --noEmit` passes clean in `packages/app`.
---

## T-083: Disallow AskUserQuestion in all headless Claude invocations
**Date:** 2026-06-20
**Built:** Every `claude` process we spawn runs headless, so the built-in `AskUserQuestion` tool is unanswerable — a call to it stalls the turn. `--allowedTools` does NOT prevent this (it's a permission allowlist, not the tool roster; `bypassPermissions` makes built-ins runnable). Fix: every spawn now passes `--disallowedTools AskUserQuestion`. Eight spawn sites total — the four arg builders in `claude-runner.ts` (`buildClaudeArgs`, `summarizeMessages`, `generateProposals`, `draftTicketFromProposal`) and the four `claude` invocations in `run-tickets.sh` (coding, coding retry, QA, handoff recovery). The chat agent additionally gets a new `NON_INTERACTIVE_NOTE` appended to its prompt telling it to surface clarifying questions as plain text instead of via a tool call.
**Files changed:** `packages/api/src/claude-runner.ts` (new `NON_INTERACTIVE_NOTE` const + appended to `fullPrompt`; `--disallowedTools` at four arg builders), `scripts/run-tickets.sh` (four invocations); docs `ENGINEERING.md` (new bullet), `ENGINEERING_ZOOMED.md` (chat-flow step 3 + new "Non-Interactive Constraint" subsection), `PRODUCT_ZOOMED.md` (Thread Modes note); ticket `## Changes`, `docs/tickets/queue.txt` (✅), this entry.
**Patterns/decisions:** Change is purely additive — `--allowedTools` lists were left exactly as-is. The prompt note goes only on the chat agent (shared `fullPrompt`, so both tech-lead and product-design modes get it) — the three one-shot utilities and the ticket-runner agents have no human in the loop, so disabling the tool is the whole fix for them. PRODUCT.md was intentionally skipped (reliability fix, not a new workflow).
**Gotchas:** `run-tickets.sh` is the canonical script copied into managed projects at runtime; this ticket edits only dialocus's copy. Syncing the change to other projects is out of scope (historically its own `sync-run-tickets-*` ticket). `--disallowedTools` works with both `--print` and `--output-format stream-json`. `tsc --noEmit` passes clean. The QA flow (underspecified request → clarifying questions as a normal turn, no hang) is the QA agent's job, not verified here.
---

## T-082: Notify when a turn finishes while the tab is backgrounded
**Date:** 2026-06-20
**Built:** Dialocus now raises an OS notification when Claude's turn finishes while the tab/PWA is backgrounded, so Neal can send a message and walk away (the phone-on-the-desk workflow). Implemented at the **backgrounded-tab** tier only — a foreground `new Notification()` fired from the running page; no Push API, no VAPID, no service-worker push handler, no backend change. New hook `use-turn-notification.ts` owns all Notifications-API logic; `message-panel.tsx` requests permission once on the first send and fires the notification from the chat's `onDone`/`onError`.
**Files changed:** new `packages/app/src/hooks/use-turn-notification.ts`; `packages/app/src/components/message-panel.tsx` (import + hook call, `ensurePermission()` in `handleSend`, `notifyIfBackgrounded(...)` in `onDone`/`onError`); docs `PRODUCT.md` (What's Built), `PRODUCT_ZOOMED.md` (new "Turn-Complete Notifications" section), `ENGINEERING.md` (bullet); ticket `## Changes`, `docs/tickets/queue.txt` (✅), this entry.
**Patterns/decisions:** The hook holds **no render state** so it needs no refs (FRONTEND.md). Permission is requested from `handleSend` (a genuine user gesture) and **only** when `Notification.permission === 'default'` — a granted/denied user is never re-prompted (the browser remembers denials; nagging is a bug). The notification no-ops unless permission is `granted` **and** `document.hidden` (a focused tab's status dot already shows completion). `tag = threadId` so a later turn in the same thread replaces rather than stacks; click handler calls `window.focus()`. Whole thing is feature-detected (`'Notification' in window`) so embedded webviews are safe no-ops. ENGINEERING_ZOOMED.md left untouched — the gesture-timing nuance is fully captured in PRODUCT_ZOOMED.
**Gotchas:** `notifyIfBackgrounded`/`onDone`/`onError` close over `thread?.title` (from the thread query), so the deps arrays include it — if the title is still loading when a turn completes the body falls back to `"Thread"`. The notification icon path `/pwa-192x192.png` depends on T-081's icons being present; if absent the OS uses a default icon (not a blocker). `tsc --noEmit` + `pnpm --filter @dialocus/app build` both clean. The live OS-notification / click-to-focus / focused-tab-suppression checks are the QA agent's `## QA Flows`, not done here.
---

## T-081: PWA installability (Add to Home Screen, standalone launch)
**Date:** 2026-06-20
**Built:** Dialocus is now an installable PWA on the on-device `localhost` setup. Added `vite-plugin-pwa` (an `@dialocus/app` devDependency) which emits a web manifest + Workbox service worker so Chrome offers Add-to-Home-Screen and the app launches standalone (no browser chrome) with its own icon and dark theme. The whole design is shaped by one constraint: the app is served by the **Vite dev server**, not a prod build — so `devOptions.enabled: true` is on (without it the SW/manifest aren't served and install is impossible), and the SW is kept off the proxied backend via `workbox.navigateFallbackDenylist: [/^\/api/, /^\/events/, /^\/ws/]` with no runtime caching for those paths, so REST + the SSE stream are never served stale. Authored one SVG monogram source (green "D" on `#111827`) and generated the raster set from it. Scope is the installable shell only — no offline support, no push (push is the separate T-082, and the app is useless offline since it drives a local server).
**Files changed:** `packages/app/vite.config.ts` (VitePWA plugin), `packages/app/index.html` (theme-color + iOS/apple-touch metas), `packages/app/package.json` (vite-plugin-pwa devDep), new `packages/app/public/{icon.svg, pwa-192x192.png, pwa-512x512.png, maskable-512x512.png, apple-touch-icon.png}`, `PRODUCT.md` + `ENGINEERING.md` (docs), plus this ticket's `## Changes`, `docs/tickets/queue.txt` (✅), and this entry.
**Patterns/decisions:** The "D" glyph is drawn as a font-independent vector **path** (filled, even-odd counter) — not an SVG `<text>` element — because the rasterizer (librsvg/resvg inside `sharp`) has no guaranteed system font; a `<text>` "D" would have rendered blank. PNGs were generated as a **one-shot** with `sharp` installed in a temp dir, so no image-processing package touches the repo's deps (ticket requirement); the committed PNG outputs are what matters, `icon.svg` is the re-generation source. Maskable uses the same glyph scaled to the centre ~78% on a full-bleed (un-rounded) background so Android's adaptive mask can't clip it; apple-touch is full-bleed (iOS masks corners itself); the two `pwa-*` "any" icons keep the rounded-square field.
**Gotchas:** `devOptions.enabled` is **load-bearing** — if a future change moves the app to a prod build/preview, revisit it (in dev the SW is served at `/dev-sw.js?dev-sw`). The denylist is the other sharp edge: never add Workbox `runtimeCaching` for `/api`/`/events`/`/ws` or a streaming turn could be served from cache. Verified at build level (`typecheck`+`build` clean; `dist/sw.js` contains `denylist:[/^\/api/,/^\/events/,/^\/ws/]`; manifest + all icons emit to `dist/`). The live install / standalone-launch / streaming-with-SW-active checks are the QA agent's `## QA Flows`, not done here.
---

## T-080: Correct the "reachable via Tailscale" access-model claim in docs
**Date:** 2026-06-20
**Built:** Documentation + code-comment correction only, no behavior changes. The app no longer runs behind Tailscale — it runs natively on the Pixel 10's Android VM and is used in the browser on that same device over `localhost`. Replaced every **live** "reachable via Tailscale" assertion with that accurate access model, and reframed the voice-input secure-context caveat generically: `getUserMedia` works on `localhost`/HTTPS but is blocked on a non-secure origin (plain HTTP that isn't `localhost`). The caveat and the defensive `navigator.mediaDevices?.getUserMedia` guard in the hook stay — only the false "plain-HTTP Tailscale IP" premise/example was removed. The two "Tailscale-only app" secrets-tradeoff lines became "single-user, local, on-device app."
**Files changed:** `PRODUCT.md` (access model + mic caveat), `PRODUCT_ZOOMED.md` (access model, secrets-tradeoff line, Secure-context limitation bullet), `ENGINEERING.md` (mic caveat), `ENGINEERING_ZOOMED.md` (secure-context detection note, secrets-tradeoff line), `packages/api/src/routes/secrets.ts` (comment), `packages/app/src/hooks/use-voice-recorder.ts` (comment). Plus this ticket's `## Changes`, `docs/tickets/queue.txt` (✅), and this HANDOFF entry.
**Patterns/decisions:** "non-secure origin (plain HTTP that isn't `localhost`)" is the chosen generic phrasing for the secure-context note across all four docs and both comments, so the wording stays consistent. The user-facing string `'Microphone needs HTTPS or localhost'` and the `if` check are untouched — comment-only changes to the two source files (`pnpm -r run typecheck` clean across shared/api/app).
**Gotchas:** Out-of-scope Tailscale hits intentionally left as historical records: `docs/HANDOFF.md` (prior T-073/T-074 entries), completed `docs/tickets/T-07x-*.md`, `tickets/frontend/*`, and `logs/`. Verified: `grep -rn "[Tt]ailscale"` over the four docs + `packages/` returns zero hits; remaining hits are only in those four historical locations.
---

## T-079: Onboard lexome-seed-core into dialocus as "Lexome Faith"
**Date:** 2026-06-20
**Built:** Operational onboarding (no dialocus source changes). Renamed sibling checkout `/Users/neal/workspace/lexome-seed-core` → `/Users/neal/workspace/lexome-faith` via plain `mv` (git fully intact: same HEAD `3e1b150`, branch `main`, 13 dirty lines, 1 stash, 7 local branches, remote `git@github.com:Lexome/lexome-faith.git`); fixed 3 stale `lexome-seed-core` path refs inside the project (`tickets/07-infrastructure-cleanup.md`, `docs/BIBLE_WALKTHROUGH.md`). Inserted a `projects` record (db `dialocus_v2`) `{id:3ccce8f0-9818-4581-aab8-f1de5197960e, name:"Lexome Faith", slug:"lexome-faith", githubRepo:"Lexome/lexome-faith"}` directly via a one-off tsx using `getDb()` (idempotent upsert by slug/name; deploy/port fields left unset); validated against `ProjectSchema`; `resolveProjectDir` → `/Users/neal/workspace/lexome-faith`. Authored the four context docs **in the project dir** from a deep 3-agent codebase read (PRODUCT.md refreshed; PRODUCT_ZOOMED.md / ENGINEERING.md / ENGINEERING_ZOOMED.md created), mining the openclaw-era CLAUDE.md/LODESTAR/STATUS/SUPABASE_AUDIT first. Captured env via `pnpm --filter @dialocus/api capture-env` — 10 keys from the untracked `server/.env` into the project's encrypted `shared` secrets (root `.env`/`.env.production` are git-tracked so intentionally not captured). Ran `syncProject` LAST, overwriting the 23 KB openclaw CLAUDE.md with the 1 KB dialocus template and writing FRONTEND.md + STANDARDS.md. Added `docs/tickets/TEMPLATE.md` (queue.txt already existed).
**Files changed:** Directory rename `lexome-seed-core`→`lexome-faith`. In the project: refreshed `PRODUCT.md`; new `PRODUCT_ZOOMED.md`, `ENGINEERING.md`, `ENGINEERING_ZOOMED.md`; sync overwrote `CLAUDE.md` and wrote `FRONTEND.md`, `STANDARDS.md`; new `docs/tickets/TEMPLATE.md`; path-fix edits to `tickets/07-infrastructure-cleanup.md`, `docs/BIBLE_WALKTHROUGH.md`. In Mongo: new `projects` doc + new `project_secrets` doc. In dialocus repo: `docs/tickets/T-079-...md` (## Changes), `docs/tickets/queue.txt` (✅), this HANDOFF entry. **No dialocus source code changed** (`pnpm -r run typecheck` clean across shared/api/app).
**Patterns/decisions:** All DB ops via throwaway tsx scripts inside `packages/api/` (so `@dialocus/shared` + `./src/*.js` resolve) using the api's own `connectDb()`/`getConfig()`/`syncProject()` — created and deleted each run, leaving zero repo footprint. Strict step order honored (rename → record → docs → capture → sync → verify); sync is last so the openclaw CLAUDE.md knowledge is preserved into the new docs before being overwritten. Deploy fields left unset per ticket — Lexome Faith keeps its own Firebase-Hosting + Cloud Run path, not the dialocus blueprint.
**Gotchas:** **The ticket's stack premise is out of date.** It frames `main` as "Supabase (~42 Edge Functions), NOT Fastify/Mongo." Reality on `main` (verified): the migration has largely **landed** — the React/Vite frontend (React Router v6, **not** TanStack Router as the ticket says) talks **only** to a **Fastify+MongoDB** API on Cloud Run (`src/lib/api.ts`, JWT); prod `.env.production` `VITE_API_URL` → `lexome-faith-api-...run.app`; only 2 README files even mention Supabase. The 40 Supabase Edge Functions + 80 PG migrations remain in `supabase/` as **dormant legacy** holding the AI/audio/KG/quiz layer, which the app **cannot reach** (no Supabase URL/key, no Fastify AI routes) — so AI features are effectively **disconnected** on `main`. The docs I wrote describe this true hybrid (Fastify-primary, Supabase-dormant), not the ticket's framing. Also corrected: verse-art is fully functional (older docs said "disabled"). Pre-existing **git-tracked** `scripts/run-tickets.sh` (openclaw-era, stale vs dialocus's) left untouched — out of scope to remove; dialocus distributes its own at runtime. `DEPLOYMENT.md`/`TEST_SETUP_INSTRUCTIONS.md` not written by sync because those global-config fields are empty (consistent with every other managed project). No cloud infra created; Supabase/Firebase/remote untouched.
---

## T-078: "Set up this machine" — one-button clone + install, plus dashboard pull
**Date:** 2026-06-20
**Built:** The runnable-host capstone over T-071 (clone) + T-077 (inject): a fresh host now gets dependencies installed, not just code cloned. New `packages/api/src/deps-ops.ts` (`installDeps({ dir })`, sibling of `git-ops.ts`, same never-throws `run`) does a **root install + out-of-workspace subpackage installs** — root install covers all workspace packages; any nested `package.json` the workspace globs don't match (e.g. lexome's `todo/manager/{server,client}`) gets its own install with its own detected package manager. Returns a structured `{ ok, locations[] }` (per-location ok/stderr) so partial success is visible. Detection/coverage logic is pure + unit-tested: `detectPackageManager`, `parseWorkspaceGlobs` (pnpm-workspace.yaml hand-parsed, no YAML dep; + root `package.json workspaces`), `isCoveredByWorkspace` (glob→regex, `**` spans `/`, `*` doesn't, `!` excludes). Routes: `POST /:id/setup` (clone-if-absent → install) and `POST /:id/install`, both sharing the existing clone/pull `gitBusy` Set. Frontend: This-machine panel gains "Set up on this machine" (absent) + "Install dependencies"/"Pull latest" (present) with per-location install results; a global "Set up this machine" in Global Settings fans out `setup` over all projects with a remote (Zustand orchestration store/hook + React Query server data, confirm dialog, non-blocking per-project failures, one-at-a-time); a "Pull latest" button promoted to the ProjectSettings header.
**Files changed:** NEW `packages/api/src/deps-ops.ts`, `packages/api/src/deps-ops.test.ts`, `packages/app/src/components/setup-machine.ts`, `setup-machine-section.tsx`, `pull-latest-button.tsx`. MODIFIED `packages/api/src/routes/git.ts`, `packages/app/src/api.ts`, `this-machine-settings.tsx`, `global-settings.tsx`, `project-settings.tsx`, PRODUCT.md, PRODUCT_ZOOMED.md, ENGINEERING.md, ENGINEERING_ZOOMED.md, `docs/tickets/T-078-...md` (## Changes).
**Patterns/decisions:** One per-project code path (`POST /setup`); the global button is a UI fan-out over it, not a separate backend orchestrator (`cloned: false` in the result = "already present"). Install shares the git busy guard so a clone can't race an install on the same dir. Global fan-out runs **sequentially** (gentler on a small host, clearer progress) — parallel was rejected. FRONTEND.md split honored: project list + setup results are React Query; in-flight per-project progress is Zustand (`setup-machine.ts`). Pull-latest button placed in the ProjectSettings header (the de-facto project dashboard — the sidebar links project name → settings) so it's not buried in the This-machine panel.
**Gotchas:** No installs were actually run end-to-end (the `installDeps` test injects a fake `run` over a temp-dir fixture) — real `pnpm/npm/yarn install` against the five target repos is the QA agent's job per ## QA Flows. Documented caveat (per ticket): **lexome has no root `dev` script** — it clones + installs fine but won't start from the existing dev-server button (out of scope). `tsc --noEmit` clean across shared/api/app; api tests 100/100 (was 84, +16).
---

## T-077: Inject project secrets as env vars when launching the dev server
**Date:** 2026-06-20
**Built:** The values-out counterpart to T-076's values-in capture: starting a project's dev server now injects its DB-stored secrets straight into the spawned process's environment, with **no `.env` file written to disk**, so a freshly-cloned checkout on a second machine runs with zero per-machine env setup. New exported helper `resolveLaunchEnv({ projectId })` in `routes/server.ts` reads the project's secrets store, resolves the **`local`** environment (`shared` + `byEnvironment.local` — where T-076 capture lands values), and returns `{ ...process.env, ...resolved }` — project secrets win on key collisions, while non-secret keys (PATH/HOME/…) still pass through. The dev-server `spawn` swapped `env: { ...process.env }` for `env: await resolveLaunchEnv({ projectId: id })`. Injected `VITE_*` keys reach the frontend because Vite exposes `VITE_`-prefixed vars from the dev process's `process.env`.
**Files changed:** `packages/api/src/routes/server.ts` (helper + spawn `env` + ticket-runner exclusion comment + 3 imports), `packages/api/src/routes/server.test.ts` (added real-Mongo before/after + 3 `resolveLaunchEnv` tests), PRODUCT.md, PRODUCT_ZOOMED.md, ENGINEERING.md, ENGINEERING_ZOOMED.md, `docs/tickets/T-077-...md` (## Changes).
**Patterns/decisions:** Locked/empty fallback never blocks launch — `SecretsLockedError` is caught → `{ ...process.env }`; an absent store resolves to `{}` → same merge. Both paths log a greppable, **values-redacted** `INFO:` line (counts/names only). The store reader is an injectable param (`readStore = readSecretsStore`) **only** so the locked path is unit-testable on a host that already has a real key file — mirrors the `gh = runGh` IoC seam in `routes/secrets.ts` (this host *has* `~/.dialocus/secrets-key`, so env-unsetting can't simulate locked). **Deliberate decision:** the ticket runner (`POST /tickets/run`) is NOT injected — a coding/QA agent with the prod Mongo URI in its env is a bigger blast radius than a dev server; left as-is with a one-line comment.
**Gotchas:** Tests run against the real shared Mongo (test DB `dialocus_test_server`, passphrase `test-passphrase`), cleaned up in `after`. `tsc --noEmit` clean; 84/84 api tests pass (was 81, +3). Nothing was executed against a real project's live dev server — that's the QA agent's job per ## QA Flows.
---

## T-076: Capture local .env values into the secrets DB
**Date:** 2026-06-20
**Built:** A one-shot, idempotent host script that pulls each project's scattered, untracked `.env*` files into the encrypted shared secrets DB so a second machine can run them (the values-in step before T-077 injects and T-078 stands up a new host). Discovery uses git as the source of truth for "won't ship with a clone" — unions `git ls-files --others --ignored --exclude-standard` and `git ls-files --others --exclude-standard`, pathspecs `:(glob)**/.env*` + `:(glob).env*` to catch files at any depth, filters `node_modules`/`.env.example`, sorts for determinism. Files are flattened into one map per project (same key, differing values → prefer non-localhost, else first-encountered; identical = no conflict) and merged into the project's `shared` layer — overwriting existing shared keys but skipping any key already tracked `perEnv` (preserves the shared-XOR-perEnv invariant). Locked-guard (no encryption key → warn + exit, never plaintext), per-project no-checkout/no-files skips, greppable value-redacted INFO/WARN logging.
**Files changed:** `packages/api/src/dotenv-parse.ts` (new — `parseDotEnv` extracted from `routes/secrets.ts`), `packages/api/src/env-capture.ts` (new), `packages/api/src/scripts/capture-env.ts` (new), `packages/api/src/env-capture.test.ts` (new, 15 tests), `packages/api/src/routes/secrets.ts` (import shared parser, delete inline copy), `packages/api/package.json` (`capture-env` script), PRODUCT.md, PRODUCT_ZOOMED.md, ENGINEERING.md, ENGINEERING_ZOOMED.md, `docs/tickets/T-076-...md` (## Changes).
**Patterns/decisions:** Pure logic (`flattenEnvFiles`, `mergeCapturedIntoShared`, `parseDotEnv`) split from git/fs/DB I/O so the dedup + invariant rules are unit-tested without a live DB — matches the provisioning-module testability pattern (injectable `run`); no DB test harness exists in this package, so no real-Mongo test was added. Reuses `resolveProjectDir`, `getProjectGitStatus`, the never-throws `run`, and `writeSecretsStore` — no new infra. Run with `pnpm --filter @dialocus/api capture-env`.
**Gotchas:** The script writes to the **shared production DB** — it was deliberately NOT executed during implementation (it mutates real secrets); the operator runs it on the machine that has the checkouts + key. `parseDotEnv` trims the line then the key but NOT the value (value keeps a leading space after `=`) — a test initially got this wrong. Agreed known consequence (documented, not solved): a `VITE_*`/base-URL key that's localhost in `.env.development` and prod in `.env.production` captures as the **prod** value, so the new machine's frontend talks to the deployed API — override per-key in the Secrets tab. `tsc --noEmit` clean; 81/81 tests pass.
---

## T-075: Tech-lead prompt must forbid editing completed tickets
**Date:** 2026-06-19
**Built:** Encoded the `✅`-means-done convention into the tech-lead agent prompt so it checks ticket status before touching any ticket and never edits a completed one. Two prompt-string edits in `packages/api/src/claude-runner.ts`: (1) the tech-lead `modePrompt` now carries a paragraph — tickets marked `✅` in `queue.txt` (or already implemented/committed) are DONE and immutable, check `✅` status before creating or editing any ticket, new work on a shipped feature = a NEW ticket; this is the authoritative ticket-discipline location. (2) `DEV_FLOW_REMINDER` (the per-turn `[Remember: …]` line re-appended every turn) gained `Never edit a ticket marked ✅ done — new work = new ticket.` so the rule survives long conversations after the preamble scrolls out of attention. Prompt text only — no behavior, schema, route, or UI change.
**Files changed:** `packages/api/src/claude-runner.ts`, `docs/tickets/T-075-guard-completed-tickets-in-prompt.md` (## Changes).
**Patterns/decisions:** No doc changes — PRODUCT/PRODUCT_ZOOMED untouched (internal agent guardrail, not user-facing); ENGINEERING/ENGINEERING_ZOOMED untouched (the tech-lead prompt isn't documented as a subsystem, and the zoomed doc references the prompt constants only to describe the dev-server/attachment injections spliced around them, not the constants' rule content — no natural spot for the convention).
**Gotchas:** No unit test added — `claude-runner.ts` has no existing test and the three prompt constants are module-private, so asserting on them would mean exporting internals just for a no-logic string change (disproportionate, and standing up new test infra was explicitly out of scope per the ticket). `tsc --noEmit` passes clean for the api package.
---

## T-074: Set the secrets encryption key from the UI
**Date:** 2026-06-19
**Built:** The AES master key that unlocks the encrypted secrets store can now be set from the UI, not just from `DIALOCUS_SECRETS_KEY`. New `secrets-key-file.ts` is the **only** module touching `~/.dialocus/secrets-key` (raw key, mode `0600`, sync read with an in-process cache that also caches the absent-file `null`, plus `invalidateKeyFileCache()` the set path calls after writing). `secrets-crypto.ts`'s `passphrase()` is now **env-or-file with env winning**; added `secretsKeySource(): 'env'|'file'|null` and rebuilt `isSecretsKeyConfigured()` on it (env-configured hosts behave exactly as before). Three host-level endpoints in `routes/secrets.ts` (NOT behind the `locked()` guard — their job is to set/inspect the key): `GET /api/secrets/key-status` → `{ configured, source }`, `POST /api/secrets/key` (generate `randomBytes(32).base64` **or** paste; `409` when env-managed or a file key already exists — set is additive, no rotation; `400` for `< 16` chars; on success writes the file, runs `migrateLocalSecretsToDb()` so local secrets land in the DB with no restart, returns `{ source:'file', key }`), and `GET /api/secrets/key` reveal-to-copy. Frontend: a `SecretsEncryptionSection` in Global Settings (three states: env-managed / file-enabled / not-configured-setup with Generate primary + paste secondary), a one-time copyable key block with the lose-it-and-it's-gone warning, Reveal, and live invalidation of `secrets-key-status` + per-project `secrets` queries; the per-project locked panel now links to Global Settings → Secrets Encryption.
**Files changed:** `packages/api/src/secrets-key-file.ts` (new), `packages/api/src/secrets-crypto.ts`, `packages/api/src/routes/secrets.ts`, `packages/api/src/routes/secrets-key.test.ts` (new), `packages/shared/src/schemas/secrets-key.ts` (new), `packages/shared/src/index.ts`, `packages/app/src/api.ts`, `packages/app/src/components/global-settings.tsx`, `packages/app/src/components/secrets-settings.tsx`, PRODUCT.md, PRODUCT_ZOOMED.md, ENGINEERING.md, ENGINEERING_ZOOMED.md, `docs/tickets/T-074-secrets-key-from-ui.md` (## Changes).
**Patterns/decisions:** Set-key validation (exactly-one-of generate/key, the `≥ 16` floor) lives in the **route**, not the Zod schema — the schema is a loose `{ generate?, key? }` shape, so error messages stay clean (a union schema produced messy errors). The derived-key cache in `secrets-crypto.ts` keys on the passphrase string, so a UI-set key just misses once and re-derives — confirmed in a comment, no cache change needed. `SecretsLockedError` and the `locked()` 400 message are now source-agnostic ("no encryption key set on this machine"); the frontend still keys its lock detection on the `'Secrets locked'` prefix, which is preserved.
**Gotchas:** **No frontend test** — the app package still has zero frontend test infra (no vitest/jsdom/testing-library, no `test` script outside the api package), same constraint T-073 hit; standing one up is a monorepo-wide pattern to escalate, so the section's UI behavior is left to ## QA Flows. Backend is fully covered: 8 new tests in `secrets-key.test.ts` (key-file round-trip + `0600`, source precedence, all three endpoints incl. both 409 guards) using a throwaway `$HOME` per test so the real `~/.dialocus/secrets-key` is never touched. **`tsc --noEmit` clean for all three packages; all 66 api tests pass (8 new; requires local MongoDB).** Not browser-verified — the Generate/paste/reveal flow and the live lock-clear go to the QA agent. The reveal endpoint and on-disk cleartext key via a no-auth endpoint are an explicit, ticket-acknowledged tradeoff for this single-user Tailscale-only app.
---

## T-073: Voice input — push-to-talk transcription into the composer
**Date:** 2026-06-19
**Built:** The app's **first direct third-party AI API call** (every other AI interaction spawns the `claude` CLI). A mic button in the composer records a clip and dictates it via OpenAI transcription, appended to the textarea for review — never auto-sent. Backend: new stateless `POST /api/transcribe` (`routes/transcribe.ts`) forwards a multipart audio file to OpenAI `gpt-4o-mini-transcribe` using the Node 22 global `fetch`/`FormData`/`Blob` (no `openai` SDK, no new dependency), returns `{ text }`. `OPENAI_API_KEY` is read at request time and checked **before** `req.file()` so an unset key short-circuits to a 400 "Transcription not configured" (locks like the Secrets feature) without touching the body; 25 MB cap; OpenAI non-2xx is logged server-side and returned as a generic 502 (raw body never leaks). Frontend: new `use-voice-recorder` hook owns the imperative media lifecycle (MediaRecorder/MediaStream/chunk buffer as commented refs; status/error as local state), detects missing `navigator.mediaDevices` (plain-HTTP Tailscale) with a clear error rather than crashing; `chatApi.transcribe(blob, mimeType)` mirrors the existing upload FormData pattern; mic button in the composer toggles record/stop, appends the transcript (space-joined, never replaces), refocuses, is allowed while streaming, disabled only while transcribing, and surfaces `error` as inline red text.
**Files changed:** `packages/api/src/routes/transcribe.ts` (new), `packages/api/src/routes/transcribe.test.ts` (new), `packages/api/src/index.ts`, `packages/app/src/hooks/use-voice-recorder.ts` (new), `packages/app/src/api.ts`, `packages/app/src/components/composer.tsx`, `PRODUCT.md`, `PRODUCT_ZOOMED.md`, `ENGINEERING.md`, `ENGINEERING_ZOOMED.md`, `docs/tickets/T-073-voice-input-transcription.md` (## Changes).
**Patterns/decisions:** Model id is a single named constant `TRANSCRIBE_MODEL = 'gpt-4o-mini-transcribe'` at the top of `transcribe.ts` (swap to `gpt-4o-transcribe` for accuracy) with a `// REVISIT:` note pointing at OpenAI's streaming GPT-Realtime-Whisper as the live-dictation upgrade path. The Buffer→Blob hop needs `new Blob([new Uint8Array(buf)], …)` — a raw Node `Buffer` isn't assignable to `BlobPart` under strict TS. Lock check is intentionally before `req.file()` (a test asserts this short-circuit). Hook state is local (interaction-scoped), not Zustand/React Query, consistent with composer's existing ephemeral state.
**Gotchas:** **Frontend hook test was deliberately NOT written** — the app package has zero frontend test infrastructure (no vitest/jest/jsdom/testing-library, no `test` script anywhere in the monorepo; only the api package tests, via `node:test`). The ticket asked for a jsdom hook test, but that requires standing up a whole frontend test stack — a new monorepo-wide pattern STANDARDS says to escalate. I asked Neal; the question was dismissed, so I took the conservative default: skip it, document it, defer as a follow-up (recorder behavior is covered by the ticket's QA Flows). **Follow-up:** decide on a frontend test runner (vitest aligns with vite) and backfill the `use-voice-recorder` test. **Not browser-verified** — the mic UI, record→transcribe round-trip, append behavior, streaming-allowed, and permission-denied/secure-context error states go to the QA agent (see ## QA Flows). Backend: `tsc --noEmit` clean for all packages; all 58 api tests pass (4 new; requires local MongoDB).
---

## T-072: Move secrets into the shared DB, encrypted at rest
**Date:** 2026-06-15
**Built:** The third multi-device piece: project secret **values** moved out of per-machine local files into the shared Mongo collection `project_secrets`, **encrypted at rest** (AES-256-GCM), so a second host pointed at the same Atlas (with the same key) reads the same secrets. New `secrets-crypto.ts` owns the crypto: key material is the passphrase `DIALOCUS_SECRETS_KEY` (the **same** secret on every machine — it decrypts shared ciphertext), a 32-byte key derived once via `scryptSync(passphrase, 'dialocus-secrets-v1', 32)` and cached; `encryptValue` is AES-256-GCM with a random 12-byte IV per call returning a self-describing `iv:authTag:ciphertext` (base64) string, `decryptValue` throws on wrong-key/tamper. `secrets-store.ts` was rewritten internally (Mongo-backed, encrypted) while keeping its **exact public interface** — read decrypts the doc into the plaintext in-memory `SecretsStore`, write encrypts then upserts; value strings are ciphertext, key names + `environments` + `meta` stay plaintext. New `secrets-migrate.ts` runs a one-time idempotent startup migration of `~/.dialocus/projects/*.json` → encrypted DB (local file **retained as backup**). When `DIALOCUS_SECRETS_KEY` is unset the feature is **locked**: every `routes/secrets.ts` handler returns `400 "Secrets locked: set DIALOCUS_SECRETS_KEY"` (via a `locked(reply)` guard), the Secrets tab shows an inline locked panel, and the rest of the app runs; during a bootstrap run the lock surfaces as a normal step failure.
**Files changed:** `packages/api/src/secrets-crypto.ts` (new), `packages/api/src/secrets-migrate.ts` (new), `packages/api/src/secrets-store.ts` (rewritten internals, same interface), `packages/api/src/index.ts`, `packages/api/src/routes/secrets.ts`, `packages/api/src/routes/secrets.test.ts`, `packages/app/src/components/secrets-settings.tsx`, `packages/app/src/api.ts`, `PRODUCT.md`, `PRODUCT_ZOOMED.md`, `ENGINEERING.md`, `ENGINEERING_ZOOMED.md`, `docs/tickets/T-072-secrets-encrypted-in-db.md` (## Changes).
**Patterns/decisions:** Blast radius kept to one module — `routes/secrets.ts` and bootstrap call the unchanged store interface; only the internals changed. Crypto: random IV per value is the real protection; the scrypt salt is a fixed non-secret domain-separation constant. Lock is checked two ways: routes guard explicitly with `locked(reply)` (clean 400, no stacktrace); store also `assertSecretsAvailable()`s so the bootstrap path throws → step failure (resumable once the key is set). `pushSecretsToGithub` (exported, used by route + bootstrap) is NOT guarded itself — the route guards before calling it, and bootstrap *wants* the throw. The doc schema `.parse` strips Mongo's `_id` (zod non-strict).
**Gotchas:** `tsc --noEmit` clean for all 3 packages; all 54 api tests pass (requires local MongoDB + the test sets `DIALOCUS_SECRETS_KEY`). `secrets.test.ts` previously hit the on-disk store; rewired to connect to a test DB (`dialocus_test_secrets`) and clean up the `project_secrets` doc — node's test runner isolates files in separate processes so its `MONGODB_DB` doesn't collide with bootstrap.test.ts's. **Not browser-verified** — locked-state UI, end-to-end add/reveal, the ciphertext-in-DB spot-check, and the second-machine read go to the gstack QA agent (see ## QA Flows). Follow-ups: key rotation tooling (rotating `DIALOCUS_SECRETS_KEY` needs a re-encrypt pass), and eventually pruning the retained legacy local files.
---

## T-071: Set up project on this machine (clone / pull)
**Date:** 2026-06-15
**Built:** The second multi-device piece on top of T-070's per-machine paths: Dialocus can now **make a project's code present on whatever host the backend runs on**. A new module `packages/api/src/git-ops.ts` is the single owner of clone/pull/status — `cloneProject({ ownerRepo, dir })` (HTTPS so the `gh` credential helper authenticates, refuses a non-empty target, creates the projects root), `pullProject({ dir })` (`git pull --ff-only`, **non-destructive by contract** — a diverged/dirty tree fails and surfaces git's stderr, never force/stash/discard), and `getProjectGitStatus({ dir })` (`{ exists, isRepo, branch?, dirty?, ahead?, behind? }`, each sub-check tolerating absence). To know *what* to clone on a fresh host, the project record now stores a portable `githubRepo` = **`owner/repo`** (not a bare name, and not resolved from `gh api user` at clone time): persisted at bootstrap (`ensureRepo` now returns the resolved `ownerRepo`, the `createGithubRepo` step writes it via a new `setProjectGithubRepo` effect) and backfilled at startup from each existing checkout's `origin`. `routes/git.ts` exposes `GET /git-status`, `POST /clone`, `POST /pull` (busy-`Set` guarded → 409). Frontend adds a **"This machine"** panel in Project Settings overview (`this-machine-settings.tsx`): Clone when absent, branch + dirty/ahead/behind + Pull when present, surfacing git's message on failure.
**Files changed:** `packages/api/src/git-ops.ts` (new), `packages/api/src/routes/git.ts` (new), `packages/app/src/components/this-machine-settings.tsx` (new), `packages/shared/src/schemas/project.ts`, `packages/api/src/provisioning/github.ts`, `packages/api/src/bootstrap/{steps,effects}.ts`, `packages/api/src/routes/deploy.ts`, `packages/api/src/project-paths.ts`, `packages/api/src/index.ts`, `packages/app/src/api.ts`, `packages/app/src/components/project-settings.tsx`, `packages/api/src/provisioning/provisioning.test.ts`, `packages/api/src/bootstrap/bootstrap.test.ts`, `PRODUCT.md`, `PRODUCT_ZOOMED.md`, `ENGINEERING.md`, `ENGINEERING_ZOOMED.md`, `packages/api/src/provisioning/CLAUDE.md`, `docs/tickets/T-071-clone-project-on-this-machine.md` (## Changes).
**Patterns/decisions:** clone/pull live in `git-ops.ts`, **not** `provisioning/github.ts` (which stays creation-only) — both use the shared never-throws `run` helper from `provisioning/cli.ts` so failures return `{ ok, error }` with git's stderr. `githubRepo` is `owner/repo` so it's host-independent; `resolveHttpsRemote` was refactored to return `{ url, ownerRepo }` and thread the owner up through `pinOriginToHttps`/`ensureRepo` in both create and exists branches. `parseOwnerRepo` handles both HTTPS and SSH origin forms. Backfill order matters: `backfillProjectGithubRepos()` runs **after** `backfillProjectSlugs()` in `index.ts` because it relies on slug-based `resolveProjectDir`. Pull failures return **409** (expected conflict, surface git's message) not 500. Ahead/behind from `git rev-list --left-right --count @{upstream}...HEAD` (left=behind, right=ahead).
**Gotchas:** `tsc --noEmit` clean for all 3 packages; all 54 api tests pass. Adding the `ownerRepo` field to `ensureRepo`'s return **broke 3 existing `provisioning.test.ts` deepEqual assertions** — updated them to expect the field. Adding the `setProjectGithubRepo` effect required updating `bootstrap.test.ts`'s fake. **Not browser-verified** — the core "clone onto a host that lacks the checkout" flow needs a second machine and goes to the gstack QA agent. `gh` must be authenticated on the host (documented precondition, not enforced — auth failures surface as git's stderr). Deferred follow-ups: secrets onto a new machine (next ticket), branch switching / conflict resolution / force / stash, automatic clone-on-open, cross-machine concurrency/ownership guard.
---

## T-070: Per-machine project path resolution
**Date:** 2026-06-15
**Built:** A project's working directory is now **resolved per-machine** from a persisted `slug` instead of a stored absolute path — the keystone for multi-device use (same Atlas record → each host's own local checkout). New module `packages/api/src/project-paths.ts` is the single source of truth: `resolveProjectsRoot()` (env `DIALOCUS_PROJECTS_ROOT` > `global_config.projectsRoot` with `~` expansion, throws if non-absolute) and `resolveProjectDir({ project })` = root + `slug`. Replaced the duplicated `project.workingDirectory ?? project.directory` expression at ~20 call sites with `await resolveProjectDir({ project })`. `ProjectSchema` gains required `slug`; `directory` is now optional/legacy/vestigial; read endpoints attach a computed response-only `resolvedDirectory`. A startup migration backfills `slug = basename(directory)` for old records and logs a greppable `WARN:` on path divergence. Project Settings shows the directory read-only.
**Files changed:** `packages/api/src/project-paths.ts` (new), `packages/shared/src/schemas/project.ts`, `packages/api/src/routes/{projects,chat,threads,sync,secrets,deploy,server,proposals}.ts`, `packages/api/src/bootstrap/steps.ts`, `packages/api/src/index.ts`, `scripts/run-tickets.sh`, `packages/app/src/components/{project-settings,global-settings}.tsx`, `PRODUCT.md`, `PRODUCT_ZOOMED.md`, `ENGINEERING.md`, `ENGINEERING_ZOOMED.md`, `docs/tickets/T-070-per-machine-project-paths.md` (## Changes).
**Patterns/decisions:** `slug`/`expandHome` stay defined in `bootstrap/derive.ts` (pure, dependency-free, unit-tested) and are **re-exported** from `project-paths.ts` — one implementation, derive keeps zero DB deps. `resolveProjectDir`'s param is intentionally a loose `Record<string, unknown>` (validating slug at runtime) because Mongo's `Document` index signature does NOT structurally satisfy a named-property target like `{ slug: string }` — direct casts hit TS2352/TS2345. Migration is **startup** (`backfillProjectSlugs` in `index.ts`), not on-read, because every cwd read now depends on slug existing. `deploy.ts`/`proposals.ts` directory helpers became async (awaited at call sites). Bootstrap's `createProjectRecord` persists slug + drops `directory`, but the run's own fs steps still use `params.directory`.
**Gotchas:** `tsc --noEmit` clean for all 3 packages; all 54 api tests pass. `scripts/run-tickets.sh` `check_server_running` queried projects by `directory` (which new records no longer have) — fixed to match by `slug` (= `basename(REPO_ROOT)`) with a legacy `directory` fallback, else new projects silently skip QA. The bare `POST /api/projects` records identity only and does NOT create the on-disk dir (by design — directory creation belongs to bootstrap / the next clone ticket). Non-goals deferred to follow-ups: git clone/pull onto a new machine, slug renaming / directory moving, two-backends-on-one-Atlas concurrency. Not browser-verified — QA flows go to the separate gstack QA agent.
---

## T-069: Project Next Steps — proposal engine
**Date:** 2026-06-15
**Built:** Each project gets an opt-in **Next Steps** engine. When `nextStepsEnabled`, an agent studies the project and proposes up to 3 improvements, each stored as a markdown file in `docs/proposals/` (sibling to `docs/tickets/`; the folder IS the list, no queue file). The user **promotes** a proposal → seeds a `tech-lead` discussion thread (linked via the thread's new `proposalId`) → discusses → **drafts a ticket** from a banner in that thread → the drafting agent writes the ticket + appends to `queue.txt`, the route verifies the file exists, then deletes the proposal. Generation is one idempotent **refill** endpoint (`deficit = 3 - count`, promoted proposals count) so a future scheduler can call it unchanged; dismiss frees a slot. New module `packages/api/src/proposals.ts` owns the frontmatter parse/serialize + CRUD (no YAML dep). Two one-shot agents in `claude-runner.ts` (`generateProposals` read-only → JSON drafts the API writes; `draftTicketFromProposal` full tools) via a shared `collectAssistantText` helper. UI is a Settings **Next Steps** subtab + the Draft-ticket banner in `message-panel.tsx`.
**Files changed:** `packages/shared/src/schemas/proposal.ts` (new), `packages/shared/src/index.ts`, `packages/shared/src/schemas/project.ts`, `packages/shared/src/schemas/thread.ts`, `packages/api/src/proposals.ts` (new), `packages/api/src/claude-runner.ts`, `packages/api/src/routes/proposals.ts` (new), `packages/api/src/index.ts`, `packages/app/src/api.ts`, `packages/app/src/components/next-steps-settings.tsx` (new), `packages/app/src/components/project-settings.tsx`, `packages/app/src/components/message-panel.tsx`, `PRODUCT.md`, `PRODUCT_ZOOMED.md`, `ENGINEERING.md`, `ENGINEERING_ZOOMED.md`, `docs/tickets/T-069-project-next-steps-proposals.md` (## Changes).
**Patterns/decisions:** Frontmatter parser is hand-rolled — values are everything after the first `: ` (titles may contain `:`); bare `key:` → empty. Canonical id is the frontmatter `id`, never the filename. `MAX_PROPOSALS = 3` is single-sourced in `proposals.ts` (and mirrored as a const in `next-steps-settings.tsx`). Expensive ops guarded by an in-memory `proposalsBusy` Set (409 if busy). Draft is **verify-then-remove**: proposal only deleted after the ticket file is confirmed on disk. Project dir resolved as `project.workingDirectory ?? project.directory` (mirrors `server.ts`).
**Gotchas:** `tsc --noEmit` clean for all 3 packages. Spec called for a shadcn `Switch` but the app has no shadcn Switch (only a `dialog` primitive; only `@radix-ui/react-dialog` installed) — used a small accessible `role="switch"` Tailwind button instead of adding a dep. Both new agents are multi-second spawns (study/draft) — UI shows spinners. `readdir(...).catch((): string[] => [])` needs the explicit return type or TS infers `never[]` and `.includes` breaks. Not browser-verified — QA flows go to a separate gstack QA agent.
---

## T-068: Mobile chat UX — drawer sidebar + touch-usable chat loop
**Date:** 2026-06-15
**Built:** Made the core chat loop (open app → pick thread → read → reply) usable at phone-portrait (~390px). Tailwind `md` (768px) is the divide: at `md`+ the original static two-column layout is **visually unchanged**; below `md` the `w-64` sidebar becomes a `fixed` off-canvas drawer (`-translate-x-full` ↔ `translate-x-0`, `transition-transform`) with a tap-to-close scrim, toggled by a hamburger in a new `md:hidden` top bar that also carries the Dialocus/Settings links (the in-sidebar header is `hidden md:flex`). Drawer state is a transient Zustand flag (`isSidebarOpen`, not persisted); the shell auto-closes it on every navigation via a single `useRouterState` pathname subscription rather than per-link handlers. Made hover-only sidebar row actions always-visible/tappable on touch, shrank the composer textarea on mobile, bumped composer/sidebar icon buttons to ≥44px touch targets, widened chat bubbles on narrow screens, and added top padding to the mobile feed so the absolute mode indicator doesn't overlap the first message. Config screens (settings tabs, secrets, deploy, wizard) intentionally stay desktop-shaped — follow-up tickets.
**Files changed:** `packages/app/src/store.ts`, `packages/app/src/app.tsx`, `packages/app/src/components/project-sidebar.tsx`, `packages/app/src/components/composer.tsx`, `packages/app/src/components/message-feed.tsx`, `PRODUCT.md`, `PRODUCT_ZOOMED.md`, `ENGINEERING.md`, `ENGINEERING_ZOOMED.md`, `docs/tickets/T-068-mobile-chat-drawer-ux.md` (## Changes).
**Patterns/decisions:** Responsive convention: `flex md:hidden md:group-hover:flex` = "always shown on touch, hover-gated on desktop". Tap targets use `w-9 h-9 md:w-5 md:h-5` (sidebar icons) / `w-11 h-11 md:w-8 md:h-8` (composer). Textarea height driven by `min-h-[4.5rem] md:min-h-[9rem]` because `rows` isn't responsive (`rows={3}` kept as fallback). `<Outlet/>` wrapped in `flex-1 min-h-0` so route components (which use `h-full`) fill below the mobile top bar without overflowing. `message-panel.tsx` was deliberately left unchanged — the mode indicator is positioned relative to the chat area below the top bar (no collision); first-message overlap is handled by the feed's `pt-12 md:py-4`.
**Gotchas:** `tsc --noEmit` clean for `@dialocus/app`. Not visually verified in a live browser — the ticket delegates the phone-viewport QA flows to a separate gstack QA agent. Watch for: a JSX `{/* */}` comment placed directly after `return (` before the root element is a parse error (hit and fixed in message-feed); use a plain `//` comment above `return` instead.
---

## T-067: Ticket runner fails on non-`T-NNN` ticket filenames
**Date:** 2026-06-15
**Built:** The ticket runner silently did nothing for projects whose tickets aren't named `T-NNN-…` (e.g. wizard-created `01-project-docs.md`). Root cause: `ticket_id_from_filename()` piped to `grep -oE '^T-[0-9]+'`, which exits non-zero on a non-match; under `set -euo pipefail` the `ticket_id="$(...)"` command-substitution aborted the whole script at ticket selection — after `mkdir -p logs`/`format-stream.mjs` but before the `.running` lock or any status file. Fixed both the bash runner and the API to derive the id the same way: **`^T-[0-9]+` if present, else the basename without `.md`** (`01-project-docs.md` → `01-project-docs`). The bash helper now `|| true`s the grep and always echoes a non-empty id so `set -e` can't trip; `server.ts` gained an exported `ticketIdFromFilename()` used by the queue endpoint (was `idMatch ? idMatch[1] : filename`, which kept `.md` and mismatched the runner). Both definitions are commented as mirrors and must stay in sync.
**Files changed:** `scripts/run-tickets.sh` (`ticket_id_from_filename`, `ticket_title_from_filename`), `packages/api/src/routes/server.ts` (new `ticketIdFromFilename` + queue endpoint), `packages/api/src/routes/server.test.ts` (new, 2 tests), `ENGINEERING_ZOOMED.md` (id-derivation note), `docs/tickets/T-067-*.md` (## Changes), `docs/tickets/queue.txt` (✅).
**Patterns/decisions:** Title derivation also strips a leading `NN-` so non-`T-` names get a sane title. `mark_complete` matches on the filename (not the id), so the `✅` rewrite is unaffected by the fallback id; the fallback (basename-sans-`.md`) is filename-safe. The cross-language rule lives in exactly two places (bash + ts), each commented pointing at the other.
**Gotchas:** `pnpm --filter @dialocus/api test` → 54/54, `tsc --noEmit` clean, bash helpers verified under `set -euo pipefail`. The live dialocus-UI run in `lexome-kids` (`.running` lock + `01-project-docs-status.json` + progress panel) is a QA-runner flow, not exercised here.
---

## T-066: Fix `gh secret set` push — invalid `--body-file` flag
**Date:** 2026-06-15
**Built:** The secrets-store push path (T-053, reused by bootstrap's `pushSecrets` step) called `gh secret set <key> --body-file -`, but `gh secret set` has no `--body-file` flag (verified gh 2.86.0: only `-b/--body` and `-f/--env-file`) — it reads the value from stdin when `--body` is absent. So `gh` rejected every push with `unknown flag: --body-file`, breaking both the Secrets tab "Push to GitHub" button and the bootstrap step. Fix: drop the `--body-file -` args (`['secret','set',key]`); the value already goes via `runGh`'s `input` (stdin), which is exactly how `gh secret set` wants it — and it stays out of argv/the process list (the original intent). One fix covers both call sites since both go through `pushSecretsToGithub`.
**Files changed:** `packages/api/src/routes/secrets.ts` (invocation + `runGh` comment; added `GhResult`/`GhRunner` types and an injectable `gh` param on `pushSecretsToGithub`), `packages/api/src/routes/secrets.test.ts` (new — 2 tests), `ENGINEERING_ZOOMED.md` (push-github line now documents stdin/no-`--body-file`), `docs/tickets/T-066-*.md` (## Changes), `docs/tickets/queue.txt` (✅).
**Patterns/decisions:** Made the gh runner injectable on `pushSecretsToGithub` (defaults to real `runGh`) so the args/stdin can be asserted without a live `gh` — mirrors the provisioning module's `RunFn` DI. Test uses the real on-disk secrets store (STANDARDS: don't mock the store) under a throwaway projectId, cleaned up in `after`. Did NOT switch to `--body "<value>"` per non-goals (that would leak the value into argv). Only PRODUCT/ENGINEERING doc touched was ENGINEERING_ZOOMED (the one place that quoted the flag); the others mention the push without the flag detail.
**Gotchas:** `pnpm --filter @dialocus/api test` → 52/52, `tsc --noEmit` clean. Live verification (Secrets tab push, bootstrap step, `lexome-kids` Resume re-entering at `pushSecrets`, `gh secret list`) is the QA runner's per ## QA Flows — not done here.
---

## T-065: Gate bootstrap on gh `workflow` token scope
**Date:** 2026-06-15
**Built:** The pair to T-064: once the bootstrap pushes over the gh OAuth token (HTTPS), GitHub rejects the initial commit because it carries `.github/workflows/deploy.yml` and the token lacks the `workflow` scope. Now caught up front in the wizard's CLI gate instead of after all cloud resources are provisioned. `auth.ts` gains a pure `parseGhScopes` (pulls the quoted scopes off `gh auth status`'s `- Token scopes:` line) and a `GhStatus` (`CliStatus & { scopes?; hasWorkflowScope? }`); `checkGh` parses scopes from the combined stdout+stderr and sets `hasWorkflowScope`. Surfaced unchanged through `GET /api/provisioning/auth`. The wizard gate (`cli-gate-step.tsx`) declares gh's `requiredScopes: ['repo','workflow']` and now derives `requiredReady` from `CLIS.every(required → cliSatisfied)`; an authed gh token missing a scope renders a third amber "Scope" row state with the exact `gh auth refresh -h github.com -s <missing>` command and keeps **Next** disabled until a Re-check shows the scope. Backstop in `steps.ts`: pure `describePushError` rewrites the raw `without `workflow` scope` git reject into the same remediation, leaving the run `failed`/resumable for an API-bypass path.
**Files changed:** `packages/api/src/provisioning/auth.ts`, `packages/app/src/api.ts`, `packages/app/src/components/bootstrap/cli-gate-step.tsx`, `packages/api/src/bootstrap/steps.ts`, `packages/api/src/provisioning/provisioning.test.ts`, `packages/api/src/bootstrap/bootstrap.test.ts` (50/50), `ENGINEERING_ZOOMED.md`, `PRODUCT_ZOOMED.md`, `packages/api/src/provisioning/CLAUDE.md`, `docs/tickets/T-065-*.md` (## Changes), `docs/tickets/queue.txt` (✅).
**Patterns/decisions:** Followed the module contract — pure parser split from I/O (`parseGhScopes` like `parseGhLogin`), never-throw `checkGh`. Frontend gate is data-driven: `requiredScopes` lives on the `CLIS` entry and `cliSatisfied` centralizes the authed+scopes check, so a future required scope (or a missing `repo`) is caught the same way and the refresh command lists *all* missing scopes. Per the non-goals, the API never runs `gh auth refresh` — the user runs it in their terminal; the wizard only detects + instructs + re-checks. `deploy.yml` stays in the initial commit (required deliverable). `tsc --noEmit` clean (api + app).
**Gotchas:** Adding `scopes`/`hasWorkflowScope` to gh's status meant the `checkAuthStatus` deepEqual test had to include them (gh status is no longer a bare `CliStatus`). The backstop only fires for an API bypass of the gate — the gate is the real fix; live end-to-end wizard verification (gate shows the missing-scope state; a `workflow`-scoped token pushes `deploy.yml` clean) is left to the QA runner per ## QA Flows. STANDARDS' mobile+desktop visual check of the missing-scope row is also QA's.
---

## T-064: Bootstrap GitHub push fails — use HTTPS remote, not SSH
**Date:** 2026-06-15
**Built:** Fixed the bootstrap "Create GitHub repo + initial commit" step failing with a misleading "Repository not found" when the host's SSH identity differs from the `gh`-authed account. `ensureRepo` now pins the project's `origin` to the HTTPS URL (`https://github.com/<owner>/<repo>.git`) in **both** the create branch and the view-first exists branch, so `git push -u origin <ref>` (unchanged in `pushInitialCommit`) authenticates via the global `gh auth git-credential` helper as the repo's owner — independent of the host's SSH key / git protocol. Owner/repo resolution is a pure `resolveHttpsRemote`: repo = last path segment of `name`; owner = explicit for `owner/repo`, else the gh-authed login (`gh api user --jq .login`) for a bare name. A new `pinOriginToHttps` does `git remote set-url origin <url>` with a `remote add` fallback when no origin exists. Normalizing the exists branch makes resuming the already-created `lexome-kids` run succeed against its stale SSH origin.
**Files changed:** `packages/api/src/provisioning/github.ts`, `packages/api/src/provisioning/provisioning.test.ts` (45/45), `ENGINEERING_ZOOMED.md`, `packages/api/src/provisioning/CLAUDE.md`, `docs/tickets/T-064-*.md` (## Changes), `docs/tickets/queue.txt` (✅).
**Patterns/decisions:** Followed the module contract — pure resolver split from I/O, primitive never throws (returns `{ ok, created, error? }`), injectable `run`. Scoped strictly to the project repo's `origin`; never mutates global git/gh config (`gh config git_protocol` untouched) per the ticket's non-goals. HTTPS-via-gh-token is chosen because it's the same identity that created the repo — robust for a headless server flow where the host SSH identity is unknown.
**Gotchas:** `set-url` fails (non-zero) when origin doesn't exist yet, hence the `remote add` fallback — both paths land the HTTPS URL. Tests assert no `git@github.com:` URL is ever set. The duplicate `lexome-kids` project records (one with a stale `/home/neal/...` dir) from earlier failed attempts are **separate cleanup**, out of scope here. Live end-to-end wizard verification is left to the QA runner per ## QA Flows. `tsc --noEmit` clean; `pnpm --filter @dialocus/api test` → 45/45.
---

## T-063: Choose Atlas project + cluster inline in the bootstrap wizard
**Date:** 2026-06-13
**Built:** The wizard's Review step now selects the Atlas **project** and **cluster** from two dependent `<select>`s populated live from the `atlas` CLI, mirroring the existing billing-account pattern end to end (primitive → route → `api.ts` → select). This removes the Global-Settings prerequisite for auto-minting `MONGO_URI`: the `atlasProjectId`/`atlasClusterName` global-config fields now only **pre-select** the dropdowns (kept as an optional default). Choosing a project sets `params.atlasProjectId` and clears `params.clusterName`; the cluster select is disabled until a project is chosen. Atlas stays optional — if the `atlas` CLI isn't authed (`listAtlasProjects` → `{ ok: false }`) the dropdowns are replaced by the existing skip-and-paste-`MONGO_URI` message (with the API error), and leaving either select empty shows the same skip hint. No orchestration change was needed — T-059's `provisionMongo` already consumes `atlasProjectId`/`clusterName`; the values just now come from the dropdowns.
**Files changed:** `packages/api/src/provisioning/atlas.ts` (read-only `listAtlasProjects`/`listAtlasClusters` + pure `parseAtlasProjects`/`parseAtlasClusters`), `packages/api/src/routes/provisioning.ts` (two GET endpoints), `packages/app/src/api.ts` (`provisioningApi.atlasProjects`/`atlasClusters` + types), `packages/app/src/components/bootstrap/review-step.tsx` (dependent selects replacing the read-only block), `packages/app/src/components/global-settings.tsx` (helper copy), `packages/api/src/provisioning/provisioning.test.ts` (+5 tests → 43/43), PRODUCT.md, PRODUCT_ZOOMED.md, ENGINEERING_ZOOMED.md, `packages/api/src/provisioning/CLAUDE.md`, `packages/app/src/components/bootstrap/CLAUDE.md`, `docs/tickets/T-063-*.md` (## Changes), `docs/tickets/queue.txt` (✅).
**Patterns/decisions:** Followed the module contract — JSON parse split into pure functions (`parseAtlasProjects`/`parseAtlasClusters` from the real `{ results: [...] }` shape), primitives never throw and return `{ ok, ... } | { ok: false, error }`, injectable `run` for tests. Frontend keeps the `{ ok }` envelope so the UI distinguishes "not authed" from "authed, zero projects". Atlas selection is **not** part of `canNext` (optional). The clusters list already returns `connectionStrings.standardSrv` — a future cleanup could let `composeMongoUri` skip its separate `clusters describe` call (noted as out-of-scope in the ticket).
**Gotchas:** Clearing the cluster on project change is two sequential `updateParam` calls (each uses functional `set`, so it's safe). The dependent cluster query is keyed `['atlas-clusters', atlasProjectId]` with `enabled: !!atlasProjectId`. `tsc --noEmit` clean across the workspace; `pnpm --filter @dialocus/api test` → 43/43. The live review-step visual (both selects, loading, not-authed fallback at mobile+desktop) is left to the QA runner per ## QA Flows.
---

## T-062: Fix bootstrap 500 on unset projectsRoot (config defaults + tilde)
**Date:** 2026-06-13
**Built:** Fixed `POST /api/provisioning/derive` returning **500 `ERR_INVALID_ARG_TYPE: path … Received undefined`** when spinning up a new project. Root cause: `getConfig()` returned the raw stored `global_config` doc with no validation, so a singleton persisted before T-059 added `projectsRoot` came back with `projectsRoot: undefined`, and `deriveBootstrapParams` then called `join(undefined, base)`. Three related fixes: (1) `getConfig()` now parses the stored doc through `GlobalConfigSchema` (spread over `{ updatedAt: now }`), so every field's `.default(...)` backfills on read — the whole "old doc missing a newer field" class is gone, and the no-doc + has-doc branches collapsed to one schema-derived line; (2) the derive route resolves a leading `~`/`~/` via a new pure `expandHome()` helper (in `derive.ts` → `os.homedir()`) and then requires `path.isAbsolute`, returning a **400** ("Set a Projects Root…") for an empty/relative root instead of crashing; (3) `expandHome` runs at the route before the still-pure `deriveBootstrapParams`, so the returned `directory` is a real absolute path — no literal `~/workspace/...` folder gets created downstream.
**Files changed:** `packages/api/src/routes/global-config.ts` (schema-parse on read), `packages/api/src/routes/bootstrap.ts` (expand + isAbsolute guard → 400), `packages/api/src/bootstrap/derive.ts` (`expandHome`), `packages/api/src/bootstrap/bootstrap.test.ts` (expandHome test), `packages/api/src/routes/global-config.test.ts` (new — getConfig defaults backfill, real Mongo), `ENGINEERING_ZOOMED.md`, `docs/tickets/T-062-*.md` (## Changes), `docs/tickets/queue.txt` (✅ T-062).
**Patterns/decisions:** `deriveBootstrapParams` stays pure — the route does the impure expansion (`os.homedir`) and passes the absolute root in, consistent with how it already injects `suffix`. Validation lives in the route (Fastify `reply.code(400)`), not in the pure function. Did NOT touch the `createDirectory` step (a user-overridden `~` directory in the wizard is not expanded yet) — kept scope to the single derive chokepoint per the ticket's non-goals.
**Gotchas:** `getConfig()` parse strips unknown keys (Zod default) — fine here, but be aware if a future field is stored without a schema entry it'll be dropped on read. The global-config test uses DB `dialocus_test_global_config`. The wizard's live 200/400 visual confirmation is left to the QA runner (## QA Flows); logic is unit-verified. `pnpm --filter @dialocus/api test` → 38/38; `tsc --noEmit` clean.
---

## T-061: Fix firebase auth detection in provisioning wizard
**Date:** 2026-06-13
**Built:** Fixed the bootstrap wizard's login gate showing **firebase as "not logged in" even when authed**. Root cause was a single pure parser: `parseFirebaseAccount` in `packages/api/src/provisioning/auth.ts` modeled `firebase login:list --json`'s `result` as an object, but the installed firebase-tools returns `result` as an **array of accounts** (`{ status: "success", result: [{ user: { email }, tokens }] }`). The object Zod parse failed → parser returned `undefined` → `checkFirebase` reported `authed: false`. Replaced the `result` schema with a Zod **union** (array branch | legacy object branch): for the array we read `result[0].user.email`; the legacy object shape (`result.user.email` / `result.allAccounts[0].user.email`) still parses, so no regression on other firebase-tools versions.
**Files changed:** `packages/api/src/provisioning/auth.ts` (parser), `packages/api/src/provisioning/provisioning.test.ts` (real array fixture → `neal@lexome.com`, legacy object case kept, empty/malformed → undefined), `ENGINEERING_ZOOMED.md` (auth-detection table: firebase `result` is an array), `docs/tickets/T-061-*.md` (## Changes), `docs/tickets/queue.txt` (✅ T-061).
**Patterns/decisions:** Bug was entirely in the pure parser — `checkFirebase` already treats "account parsed → authed" correctly, so making the parser return the email is the whole fix. No change to the other three CLI parsers, the check flow, the route, or the wizard. Tests are pure-function (parser takes stdout), matching how the other three parsers are tested — no live CLI.
**Gotchas:** `pnpm --filter @dialocus/api test` → 35/35 pass; `tsc --noEmit` clean. The wizard's visual login-gate confirmation (firebase reads authed, Next unblocked) is left to the QA runner per the ticket's ## QA Flows — not browser-verified here; the parser is unit-verified against the exact captured live output.
---

## T-060: Bootstrap wizard UI
**Date:** 2026-06-08
**Built:** The user-facing **New project wizard** — a four-step modal (Login → Review → Secrets → Build) that is now the new-project path, replacing the sidebar's inline name+directory form and driving the T-058/T-059 endpoints. New `packages/app/src/components/bootstrap/`: `bootstrap-wizard.tsx` (shell + step indicator), `cli-gate-step.tsx` (name + live CLI login gate via `GET /api/provisioning/auth` + Re-check; derives params on Next), `review-step.tsx` (editable derived params + billing-account select + read-only Atlas), `secrets-step.tsx` (masked ANTHROPIC/OPENAI/RESEND), `progress-step.tsx` (final confirm → `POST /api/bootstrap`, polls the run, renders the step list with abort/resume/per-step teardown/Open project), `store.ts` (Zustand draft, persisted-except-secrets), `field.tsx` (shared `LabeledInput`/`WizardFooter`), `CLAUDE.md`. `api.ts` gained `provisioningApi` + `bootstrapApi` + frontend auth/billing types. `pnpm typecheck` clean; browser-verified all four steps + the Global Settings Bootstrap section at desktop + mobile (375px) against real host auth state (firebase unauthed → Next gated; billing accounts from live gcloud).
**Files changed:** new `packages/app/src/components/bootstrap/{bootstrap-wizard,cli-gate-step,review-step,secrets-step,progress-step,store,field}.tsx` + `CLAUDE.md`; edited `packages/app/src/api.ts` (provisioning/bootstrap clients + types), `packages/app/src/components/ui/dialog.tsx` (`sizeClassName` prop), `packages/app/src/components/project-sidebar.tsx` (New project button + wizard), `packages/app/src/components/global-settings.tsx` (Bootstrap section: projectsRoot/atlasProjectId/atlasClusterName); docs PRODUCT.md, PRODUCT_ZOOMED.md, ENGINEERING.md, ENGINEERING_ZOOMED.md; ticket `## Changes`; `docs/tickets/queue.txt` (✅ T-060).
**Patterns/decisions:** **Server state via React Query, the multi-step form via a persisted-except-secrets Zustand draft** (FRONTEND.md). `runProjectId` is the mode switch: null → collect inputs; set (after start returns) → force the Build view and poll. Polling mirrors the deploy dashboard (1.5s while `running`, off otherwise); every control mutation writes its returned run back via `setQueryData(['bootstrap', projectId], run)`. **Native `<input>`/`<select>` + Tailwind** to match the codebase (only `Dialog` is Radix) rather than add a shadcn input set for one screen — natives are accessible platform controls. `DialogContent` gained `sizeClassName` (default `max-w-md`) so the wizard widens to `max-w-2xl max-h-[85vh] overflow-y-auto` without two `max-w-*` classes fighting; teardown-confirm is a nested `Dialog` at default width.
**Gotchas:** (1) Secret VALUES are never persisted — the store's `partialize` drops `secrets`; on resume the wizard re-sends draft secrets only if still in memory (`ANTHROPIC_API_KEY` non-empty), else relies on the server's in-memory map. (2) Re-derive guard: Next from Login re-derives only when the project name changed, so Review edits survive a Back/Next. (3) The active-run progress view (live step list + controls) was verified to render from the run the API reports, but the **full provisioning round-trip is manual** — it needs authed CLIs (firebase was unauthed on this host) + real cloud; no live bootstrap was run. (4) Dev-env note: a duplicate `pnpm dev` collides on ports 3060/3061 (app/api already running); don't start a second stack. (5) The teardown confirm only appears for steps with a `createdResource` in `succeeded` state; after teardown the step returns to `pending` (resume can recreate).
---

## T-059: Bootstrap run orchestration (resumable state machine)
**Date:** 2026-06-08
**Built:** The backend orchestration + state model + API that turns a project name into a fully-wired, deploy-ready project as one persisted, resumable run. New `packages/api/src/bootstrap/` module: `derive.ts` (pure `slug` + `deriveBootstrapParams`), `steps.ts` (the ordered 12-step `STEP_DEFS` + idempotent handlers), `runner.ts` (the `executeRun` sequencer + `start`/`resume`/`abort`/`teardown` lifecycle and the in-memory `activeRuns`/`pendingManualSecrets` maps), `effects.ts` (`BootstrapEffects` — the injectable leaf-effect boundary — + the real wiring), `teardown.ts` (createdResource kind → T-058 `delete*`), `CLAUDE.md`, and `bootstrap.test.ts`. New `bootstrap_runs` collection + `BootstrapRunSchema`/`BootstrapParamsSchema`/`ManualSecretsSchema` in `@dialocus/shared`. Global config gained `projectsRoot` + `atlasProjectId`/`atlasClusterName`. New `routes/bootstrap.ts` (registered in `index.ts`): `POST /api/provisioning/derive`, `POST /api/bootstrap`, `GET|abort|resume|teardown /api/bootstrap/:projectId`. `pnpm typecheck` clean; `pnpm --filter @dialocus/api test` → 33/33 (7 new sequencer tests on real Mongo + faked effects, plus pure derivation tests).
**Files changed:** new `packages/api/src/bootstrap/{derive,steps,runner,effects,teardown}.ts`, `bootstrap/CLAUDE.md`, `bootstrap/bootstrap.test.ts`, `packages/api/src/routes/bootstrap.ts`, `packages/shared/src/schemas/bootstrap-run.ts`; edited `packages/api/src/index.ts` (register route), `packages/api/src/provisioning/cli.ts` (+optional `signal` on `run`), `packages/api/src/routes/sync.ts` (export `syncProject`), `packages/api/src/routes/deploy.ts` (extract+export `scaffoldDeployFiles`, export `ProjectDoc`), `packages/api/src/routes/secrets.ts` (extract+export `pushSecretsToGithub`), `packages/api/src/routes/global-config.ts` (default new fields), `packages/shared/src/schemas/global-config.ts` (+fields), `packages/shared/src/index.ts` (export schema); docs PRODUCT.md, PRODUCT_ZOOMED.md, ENGINEERING.md, ENGINEERING_ZOOMED.md; ticket `## Changes`; `docs/tickets/queue.txt` (✅ T-059).
**Patterns/decisions:** **Reuse, not reimplement** — extracted `scaffoldDeployFiles` (deploy) and `pushSecretsToGithub` (secrets) and exported `syncProject` so both the routes and bootstrap share one implementation; route HTTP behavior is unchanged. Every leaf side effect goes through the single injectable `BootstrapEffects` interface, so `executeRun` is a pure decision-maker testable with fakes (STANDARDS IoC). Persist after **every** step transition (QA-runner discipline). Resume re-enters at the first non-`succeeded`/`skipped` step and never double-creates (local steps guard on fs/git; cloud steps lean on T-058's check-then-create). Abort is cooperative at the step boundary: the route flips the run to `aborted` in Mongo and aborts the run's `AbortController`, which SIGTERMs any in-flight CLI via a new optional `signal` on `cli.ts`'s `run` (threaded in through the existing injectable-`run` seam); the interrupted step is left `pending`. Secrets discipline: `MONGO_URI`/`GCP_SA_KEY` → prod env, app API keys → shared; manual secret VALUES live only in the in-memory `pendingManualSecrets` map, never the record/logs. Teardown is per-resource, explicit, never automatic; a torn-down step flips back to `pending`.
**Gotchas:** (1) Mongo serializes JS `undefined` to `null`, so clearing an optional step field uses `delete` (not `= undefined`) — else a strict schema read would fail. (2) `provisionMongo` is the only step that `skips` (never `fails`) — no Atlas config OR an Atlas CLI error → skipped with a "paste MONGO_URI" detail, so the run still completes. (3) `provisionGcp` records only `gcpProject` as the tearable resource (deleting the project removes its SA + key); the `serviceAccountKey` teardown kind exists only for union-exhaustiveness. (4) `resumeBootstrapRun`/`startBootstrapRun` `launch()` **real** effects (real CLIs/fs) — tests must NOT call them; tests drive the exported `executeRun` directly with faked effects. (5) No live-CLI end-to-end was possible here (no cloud access); the real GCP/Firebase/Atlas/GitHub round-trip + browser flows are T-060's job. (6) `createServiceAccountKey`'s key JSON is read from gcloud stdout and stored as-is; if T-060 wants per-key teardown it can parse `private_key_id` from it. T-060 should: call `POST /api/provisioning/derive` for editable defaults, gate on `GET /api/provisioning/auth`, `POST /api/bootstrap` with `{ params, manualSecrets }`, poll `GET /api/bootstrap/:projectId`, and wire abort/resume/teardown buttons; add the `projectsRoot`/Atlas fields to the global-config UI.
---

## T-058: CLI provisioning service (backend)
**Date:** 2026-06-08
**Built:** The backend primitives the bootstrap wizard needs to provision real cloud infra by shelling out to the host CLIs — a new `packages/api/src/provisioning/` module group (one file per CLI + shared infra + module `CLAUDE.md`) and a thin HTTP surface in `routes/provisioning.ts` (registered in `index.ts` next to `registerDeployRoutes`). `cli.ts` holds the shared never-throws `run({ cmd, args, cwd?, input? })` (lifted so deploy/secrets/provisioning share one) plus `cliError`/`isOnPath`/`safeJsonParse` and the `ProvisionResult`/`RunFn` types. `auth.ts` does read-only login-status for gcloud/firebase/gh/atlas (`GET /api/provisioning/auth`). `gcloud.ts`/`firebase.ts`/`atlas.ts`/`github.ts` do idempotent provision + teardown per platform. Added the repo's **first test runner** (`test` script on `@dialocus/api`: `node --import tsx --test`) and `provisioning.test.ts` — 23 `node:test` cases over the deterministic logic with an injected `run`, no live CLI. `pnpm typecheck` (whole repo) and `pnpm --filter @dialocus/api test` both clean.
**Files changed:** new `packages/api/src/provisioning/{cli,auth,gcloud,firebase,atlas,github}.ts`, `packages/api/src/provisioning/CLAUDE.md`, `packages/api/src/provisioning/provisioning.test.ts`, `packages/api/src/routes/provisioning.ts`; edited `packages/api/src/index.ts` (register route), `packages/api/package.json` (+`test` script); `ENGINEERING.md` (+Provisioning subsystem bullet), `ENGINEERING_ZOOMED.md` (+Provisioning section); ticket `## Changes`; `docs/tickets/queue.txt` (✅ T-058).
**Patterns/decisions:** Every primitive obeys four contracts — idempotent (describe/list/view first, "already exists" = success for resume), never throws on an expected CLI failure (`{ ok, ..., error }` with the CLI's own stderr, like deploy/secrets), minted secrets **returned not stored** (T-059 writes `GCP_SA_KEY`/`MONGO_URI`/Atlas password via `secrets-store.ts`), and secrets via stdin only (never argv, never logged). Testability seam: pure parsers + pure `buildMongoUri`, and an **injectable `run`** (`RunFn`, defaults to the real one) on every primitive — STANDARDS-endorsed IoC. CI service-account roles live in `CI_SERVICE_ACCOUNT_ROLES` (gcloud.ts), matched to `templates/deploy/deploy.yml`'s needs. Teardown (`delete*`) exists in each module but is **not** HTTP-exposed and is explicit-user-action-only — no auto-rollback anywhere in this ticket. PRODUCT docs left unchanged on purpose (no user-visible surface until T-059/T-060).
**Gotchas:** No live-CLI verification was possible (CI can't hit real cloud, and there's no orchestration yet) — the tests cover only the deterministic decision/parse/error-passthrough logic; the real GCP/Firebase/Atlas/GitHub round-trip is T-059's job. A few CLI-output shapes are best-effort and may need a tweak against real output: `firebase login:list --json` / `projects:list --json` / `hosting:sites:list --json` envelope (`{ result: ... }`), `gcloud iam service-accounts keys create -` writing the key to **stdout** (followed literally per ticket), and `atlas dbusers create` reading the password from stdin (we omit `--password` and pipe it). The api package now emits the `.test.ts` file into `dist` on `build` (tsc) — harmless (never imported), but if a future ticket wants a clean dist, exclude `**/*.test.ts` from the build config (kept in `include` so `tsc --noEmit` still type-checks the tests). T-059 should: reuse the existing `templates/deploy/` + `templates/skeleton/` substitution path, call these primitives in sequence with resume, store returned secrets via `secrets-store.ts`, push secrets through the existing `secrets/push-github` route (not a new `gh secret set`), and wire teardown behind an explicit destructive user action.
---

## T-057: Canonical stack skeleton (`templates/skeleton/`)
**Date:** 2026-06-08
**Built:** Closed out the canonical app-code skeleton — the runnable sibling to `templates/deploy/`. A prior run had generated the full `templates/skeleton/` tree (a pnpm workspace: `packages/{app,api,worker,shared}` + root `package.json`/`pnpm-workspace.yaml`/`tsconfig.base.json`/`.gitignore` + maintainer `CLAUDE.md` + generated-project `CLAUDE.project.md`) but died before verifying/committing. This run did **not** regenerate anything: it ran the ticket's seven-step Verification gate against a fresh token-substituted copy and all passed (install, strict typecheck ×4, build incl. Vite, `pnpm dev` with `/api/health`→`{"ok":true}` both direct on 5174 and through the Vite proxy on 5173, a headless-browser check showing "API health: ok" with zero console errors, the `shared`/`HealthSchema` wiring imported by both app and api, and a lean 31-file tree). The placeholder flow (app fetches `GET /api/health`, validated by `shared`'s `HealthSchema`) is the whole point — it proves the stack boots and the packages reference each other. Then made the doc decision and committed.
**Files changed:** `templates/skeleton/**` (confirmed, not changed); `templates/deploy/CLAUDE.md` (token table + `__PROJECT_NAME__`, from prior run); `ENGINEERING.md` (+Stack Skeleton subsystem bullet); `ENGINEERING_ZOOMED.md` (+Stack Skeleton section); ticket `## Changes`; `docs/tickets/queue.txt` (✅ T-057).
**Patterns/decisions:** Skeleton reuses the **same `__TOKEN__` mechanism** as `templates/deploy/` and adds exactly one token, `__PROJECT_NAME__` (npm-safe slug → workspace scope `@__PROJECT_NAME__/*`, page title, `CLAUDE.project.md`). Hard seam: **skeleton = app code, `templates/deploy/` = deploy config** — `firebase.json` is deliberately absent from the skeleton (it's canonical in `templates/deploy/`, scaffolded by the deploy flow). `shared`'s `main`/`types` point at raw `src/index.ts` so app (Vite) and api (tsx) consume the source directly in dev — no local build step; the `build` script exists only for CI. Mongo connect is best-effort on boot so health answers without Atlas. Two CLAUDE.md files: `CLAUDE.md` (maintainer, not copied) vs `CLAUDE.project.md` (generated project's pre-sync root baseline, overwritten by T-002 sync). PRODUCT docs left unchanged on purpose — no user-visible surface until the bootstrap wizard ships.
**Gotchas:** This ticket is **only the tree** — nothing in dialocus reads `templates/skeleton/` yet. The consumers are next in the queue: **T-058** (CLI provisioning service), **T-059** (bootstrap run orchestration — the thing that actually copies this tree + substitutes tokens), **T-060** (bootstrap wizard UI). When wiring T-059, reuse the existing `templates/deploy/` substitution path so both trees go through one mechanism, and lay `CLAUDE.project.md` down as `<project>/CLAUDE.md` *before* the T-002 sync overwrites it. pnpm warns it ignored esbuild/firebase postinstall build scripts on install — harmless here (Vite bundles its own esbuild); a real generated project may want `pnpm approve-builds`. The `worker` package has no `dev` script (build-only) and `shared` has no `dev` script, so `pnpm --parallel -r run dev` brings up only app+api, which is correct. Left the prior run's stray `logs/T-057*.log`/`logs/T-057-status.json` in the working tree — not committing those (build artifacts).
---

## T-056: Multi-environment secrets + import from .env
**Date:** 2026-06-06
**Built:** Made the per-project secrets store (T-053) environment-aware and bidirectional. The store moved from a flat `{ env, meta }` map to `{ environments, shared, byEnvironment, meta }`: a project has a permanent `local` + `prod` (plus any custom env like `staging`), and each key is either `shared` (one value everywhere) or `byEnvironment` (a different value per env), with the invariant that a key lives in exactly one layer. `resolveEnvironment(env)` = `{ ...shared, ...byEnvironment[env] }` is the materialized set the deploy-facing operations use. Two new capabilities: (1) **Import from .env** reads a project's `.env` back into the store with a preview diff (new/changed/unchanged) then a merge — the first path for values to flow UI-ward instead of only outward; (2) **multiple environments**, so you can Write `local`'s `.env`, switch and Write `prod`'s, and switch back without losing either (the store holds all envs; a `.env` holds one). Push-to-GitHub and Reconcile stay pinned to `prod`. Legacy flat stores are normalized on read (flat keys → `shared`) so nothing breaks.
**Files changed:** `packages/api/src/secrets-store.ts` (new schema + legacy migration + `resolveEnvironment`/`keyScope`/`describeStoreKeys` helpers), `packages/api/src/routes/secrets.ts` (all endpoints reworked + new `/scope`, `/environments`, `/import-env`; `parseDotEnv`), `packages/app/src/api.ts` (new types + `secretsApi` methods), `packages/app/src/components/secrets-settings.tsx` (env selector, per-env/shared rows + toggle, import preview), `PRODUCT.md`, `PRODUCT_ZOOMED.md`, `ENGINEERING.md`, `ENGINEERING_ZOOMED.md`, ticket `## Changes`.
**Patterns/decisions:** Layer invariant lives in the store module (`keyScope`, `describeStoreKeys`) so routes stay thin. Scope changes are a dedicated server-side endpoint (`POST /scope`) so the client never has to reveal a value to fork it across envs — collapsing perEnv→shared keeps the active env's value and discards the rest (UI `window.confirm`s). PUT patches are scope-preserving and 400 on a both-layers conflict. Import preview returns key + scope only for tracked keys (never values — a changed shared value would leak a secret); new keys land as perEnv under the active env (a `.env` is one environment's truth). UI kept on the existing dark Tailwind styling per the ticket (no component library); env selector is a segmented button control; switching envs re-masks per-env rows.
**Gotchas:** `tsc --noEmit` passes clean across shared/api/app (the only verification I ran — gh/git operations and the browser flows are left to QA per the ticket's QA Flows; I did not exercise push/reconcile against a real repo or the live UI). The `import-env` apply path rewrites every parsed key including `unchanged` ones (idempotent — same value). When removing a perEnv key in the editor, Save emits a `remove` for that key in *every* environment's patch (a per-env PUT remove is scoped to one env, so dropping a perEnv key fully needs all envs). Push/reconcile resolve `prod` via the `DEPLOY_ENV` constant regardless of the UI's active env.
---

## T-055: Rich live feed for coding-step logs
**Date:** 2026-06-06
**Built:** Replaced the brittle inline shell parser that populated each coding step's per-step log with a correct Node stream formatter, so the run progress panel shows a live, flowing feed of what the coding agent is doing instead of three lines. The old `while read` loop grepped for `"tool_name"` — a field that does not exist in stream-json (tool calls are `tool_use` content blocks with a `name`) — so it silently logged almost nothing. `run-tickets.sh` now materializes `logs/format-stream.mjs` at runtime from a single-quoted heredoc (required because the API distributes only `run-tickets.sh` to managed projects — a sibling file wouldn't propagate). The agent's `--output-format stream-json` stdout is piped `claude … | tee <ticketId>.log | node "$FORMATTER" <coding_log>` at both pipe sites (first run + retry). The formatter appends `[HH:MM:SS] …` lines: `🔧 <tool> <keyArg>` (keyArg derived from the parsed input per tool), `💬 <text>`, `💭 thinking…` (marker only), `✓/✗ <tool> — <summary>` for tool results (correlated via a `tool_use_id → name` map), `✓ Completed (<dur>, <turns>)`, plus a `⏱ still working…` heartbeat after 30s idle. Per-line try/catch keeps the feed flowing on malformed/partial lines.
**Files changed:** `scripts/run-tickets.sh` (embedded formatter heredoc after `mkdir -p "$LOG_DIR"`; both pipe sites rewired; dead grep logic removed), `ENGINEERING.md`, `ENGINEERING_ZOOMED.md`, `docs/tickets/T-055-rich-coding-stream-formatter.md` (## Changes). No UI/transport changes — the panel already tails `<ticketId>-<stepId>.log` every 2s and renders the richer lines as-is.
**Patterns/decisions:** Single-quoted heredoc (`<<'FORMATTER_EOF'`) so bash does no interpolation of the JS (which uses `$`, `${}`, backticks freely). Node, not bash, because the 30s idle heartbeat timer is trivial in Node and awkward in a shell read loop. `claude` stays first in each pipeline so `${PIPESTATUS[0]}` still captures the agent's exit code for the existing failure handling. Formatted per-step log is separate from the raw `tee` archive at `logs/<ticketId>.log` (unchanged). thinking content is never dumped (large + carries a signature) — only a marker.
**Gotchas:** Verified the formatter directly against the archived `logs/T-054.log` (same format it receives live): 266 readable lines vs the old 3, and the embedded copy is byte-identical to the tested version (extracted via awk + diff). Heartbeat fired at exactly 30s in a held-open-stdin test. PIPESTATUS check must be run under bash — the interactive shell here is zsh, where `${PIPESTATUS[0]}` is empty (zsh uses lowercase `$pipestatus`); the script's shebang is bash so it's fine. The live dashboard path (a real triggered run filling the panel) was NOT exercised by me — left to the QA agent per the ticket's QA Flows. `tsc --noEmit` passes clean across shared/api/app (no TS changed).
---

## T-054: GitHub Actions deploy — scaffold, trigger & status dashboard
**Date:** 2026-06-06
**Built:** Per-project deploy dashboard. Dialocus only triggers + observes; GitHub Actions does the deploy. Three capabilities, all gated on the five manifest params being saved on the project: **scaffold** (`POST /deploy/scaffold` copies `templates/deploy/{deploy.yml,firebase.json,deploy-manifest.json}` into the project — `deploy.yml`→`.github/workflows/`, `firebase.json`→root, manifest→`.dialocus/` verbatim — substituting the `__GCP_PROJECT__`/`__REGION__`/`__API_SERVICE__`/`__FIREBASE_PROJECT__`/`__HOSTING_SITE__` placeholders; same canonical-copy pattern as `run-tickets.sh`), **trigger** (`POST /deploy` resolves the ref SHA via `git rev-parse`, `gh workflow run`, captures the run id by polling `gh run list`, inserts a `deployments` record), and **status** (`GET /deployments` returns history latest-first and lazily refreshes non-terminal records from `gh run view` — no background worker). New Deploy subtab in Project Settings: status badge, Deploy/Scaffold buttons, config form, polled history.
**Files changed:** Created `packages/shared/src/schemas/deployment.ts`, `packages/api/src/routes/deploy.ts`, `packages/app/src/components/deploy-settings.tsx`. Modified `packages/shared/src/schemas/project.ts` (8 deploy-config fields), `packages/shared/src/index.ts`, `packages/api/src/index.ts` (register route), `packages/app/src/api.ts` (`deployApi`), `packages/app/src/components/project-settings.tsx` (`'deploy'` tab), and docs (`PRODUCT.md`, `PRODUCT_ZOOMED.md`, `ENGINEERING.md`, `ENGINEERING_ZOOMED.md`).
**Patterns/decisions:** Deploy state machine `queued`/`in_progress` (non-terminal) → `success`/`failed`/`cancelled` (terminal, mapped from `gh` conclusion: success→success, cancelled→cancelled, else→failed). **Lazy refresh on read** instead of a worker — a record's status trails GitHub by one read of the Deploy tab (the UI's `refetchInterval` drives it: 4s while a deploy is active, 20s idle). Completeness for scaffold/deploy is checked against SAVED project truth (Mongo), not the unsaved form, since both endpoints read Mongo; the UI tells the user to save first and names what's missing. `DeploySettings` is its own component (mirrors `SecretsSettings`) and runs its own project query + update mutation for the deploy fields, keeping `project-settings.tsx` from bloating.
**Gotchas:** `gh workflow run` does NOT return the dispatched run's id — recovered by polling `gh run list ... --event workflow_dispatch` for the newest run created at/after the trigger (10s skew buffer, 6 attempts). If capture fails the record is still inserted with `workflowRunId`/`runUrl` = null and just can't be refreshed. `gh`/`git` must be installed + authed with a git remote on the host; failures surface stderr verbatim as 400s. The `gh`-backed trigger + lazy-refresh path was NOT exercised against a live workflow run (no live deploy repo) — scaffold, the 400 paths, and `GET /deployments` (empty) were verified via curl; the Deploy tab was verified in-browser. SHA prefers the captured run's `headSha` (what GitHub built) over the local `git rev-parse` when capture succeeds.
---

## T-053: Project env & secrets store
**Date:** 2026-06-06
**Built:** Per-project secrets management. Values live in a local out-of-repo file (`~/.dialocus/projects/<projectId>.json`, shape `{ env, meta }`), never in Mongo, never logged. `secrets-store.ts` is the only module that touches that path (`readSecretsStore`/`writeSecretsStore`, Zod-validated). New `routes/secrets.ts` (registered in `index.ts`): `GET /secrets` (keys + meta + manifest required/optional + missingRequired, **never values**), `GET /secrets/:key` (reveal one), `PUT /secrets` (patch `{ set?, remove? }`), `POST /secrets/write-env` (writes `.env`, appends `.env` to `.gitignore` if missing), `POST /secrets/push-github` (`gh secret set --body-file -`, value via stdin), `GET /secrets/reconcile` (`gh secret list --json name,updatedAt` → three name-level drift buckets). New `secrets-settings.tsx` masked editor wired into `project-settings.tsx` as a `'secrets'` subtab; client methods in `api.ts`. Manifest read from `<projectDir>/.dialocus/deploy-manifest.json` falling back to dialocus's `templates/deploy/deploy-manifest.json`, validated by `DeployManifestSchema` (from T-052).
**Files changed:** Created `packages/api/src/secrets-store.ts`, `packages/api/src/routes/secrets.ts`, `packages/app/src/components/secrets-settings.tsx`. Modified `packages/api/src/index.ts`, `packages/app/src/api.ts`, `packages/app/src/components/project-settings.tsx`, and docs (`PRODUCT.md`, `PRODUCT_ZOOMED.md`, `ENGINEERING.md`, `ENGINEERING_ZOOMED.md`).
**Patterns/decisions:** `PUT` is a **patch** (`set`/`remove`), not a full-map replace — the masked editor only knows revealed/typed values, so a full-map PUT would clobber untouched secrets. Reveal is a separate per-key GET; the list never returns values. Tracked rows have a read-only KEY (rename = remove + add) to keep the diff unambiguous. Push pipes values via stdin (`--body-file -`) so they never hit argv. Reconcile is name-level only because `gh secret list` never returns values. Fastify routes static `/secrets/reconcile` ahead of param `/secrets/:key` — no collision.
**Gotchas:** `gh` must be installed + authenticated on the host and the project dir must have a git remote, else push/reconcile return a structured `{ error: <gh stderr> }`. Verified the UI (tab renders, required-missing chips, reveal toggle, no console errors) and the API end-to-end via curl against the dialocus project; `gh`-backed push/reconcile not exercised against a live repo. The store dir is created lazily on first write, so a project with no secrets has no file (reads as empty).
---

## T-052: Deployment blueprint standard + canonical templates
**Date:** 2026-06-06
**Built:** Established the source-of-truth deploy artifacts. Created the repo-root `DEPLOYMENT.md` standard (canonical monorepo layout, 3-job deploy model, GCP CI auth via `GCP_SA_KEY`, env injection, secrets/params, optional modules). Added `templates/deploy/` with a generalized `deploy.yml` (API→Cloud Run, frontend→Firebase Hosting, worker→Firebase Functions; `push: main` + `workflow_dispatch`; `__TOKEN__` placeholders), `firebase.json` (hosting + functions), `deploy-manifest.json`, and a `CLAUDE.md`. Added `DeployManifestSchema` to `@dialocus/shared` so T-053/T-054 import the contract. Distributed `DEPLOYMENT.md` exactly like FRONTEND.md/STANDARDS.md: `deploymentMd` on global config schema, written in `syncProject()`, editable in Global Settings.
**Files changed:** Created `DEPLOYMENT.md`, `templates/deploy/{deploy.yml,firebase.json,deploy-manifest.json,CLAUDE.md}`, `packages/shared/src/schemas/deploy-manifest.ts`. Modified `packages/shared/src/index.ts`, `packages/shared/src/schemas/global-config.ts`, `packages/api/src/routes/global-config.ts`, `packages/api/src/routes/sync.ts`, `packages/app/src/components/global-settings.tsx`, and docs (`PRODUCT.md`, `PRODUCT_ZOOMED.md`, `ENGINEERING.md`, `ENGINEERING_ZOOMED.md`).
**Patterns/decisions:** Manifest `params` map to placeholder tokens (`gcpProject`→`__GCP_PROJECT__`, etc.); mapping documented in `templates/deploy/CLAUDE.md` and ENGINEERING_ZOOMED. `deploy.yml` uses `pnpm --filter "*shared"` globs (not hardcoded scopes) so it works for any project's npm scope. Templates are scaffolded by T-054 (not synced); only `DEPLOYMENT.md` rides the sync path.
**Gotchas:** Dialocus has no `packages/worker` — the worker job is template-only for managed projects, so don't expect it to run against dialocus itself. The manifest's optional secrets (`OPENAI_API_KEY`, `RESEND_API_KEY`) are not yet wired into `deploy.yml`'s `--set-env-vars`; add per-project as needed. T-053/T-054 are the consumers and are not built yet.
---

## T-051: Upgrade dialogue agent and ticket runner to opus 4-8
**Date:** 2026-05-30
**Built:** Updated both Claude invocation sites to `claude-opus-4-8`. The dialogue agent (`packages/api/src/claude-runner.ts`) had two hardcoded `claude-opus-4-7` strings (in `buildClaudeArgs` and `summarizeMessages`). The ticket runner (`scripts/run-tickets.sh`) had four `--model sonnet` occurrences covering the QA agent, primary coding agent, handoff recovery fallback, and QA retry coding agent. Because dialocus distributes `run-tickets.sh` to managed projects on each run (T-046), this single edit propagates to all downstream repos automatically.
**Files changed:**
- `packages/api/src/claude-runner.ts` — replaced two `claude-opus-4-7` → `claude-opus-4-8`
- `scripts/run-tickets.sh` — replaced four `--model sonnet` → `--model claude-opus-4-8`
**Patterns/decisions:** Used `replace_all` for both files; no other logic or flags touched.
**Gotchas:** None.
---

## T-050: Message paragraph spacing
**Date:** 2026-04-20
**Built:** Installed `@tailwindcss/typography` and registered it in `packages/app/tailwind.config.js`. The `prose prose-invert prose-sm max-w-none` classes in `message-feed.tsx` were already correct — they just had no plugin backing them. Adding the plugin activates all prose spacing (paragraphs, lists, headings) via Tailwind's typography defaults.
**Files changed:**
- `packages/app/package.json` — added `@tailwindcss/typography ^0.5.19` to devDependencies
- `packages/app/tailwind.config.js` — added `require('@tailwindcss/typography')` to plugins array
**Patterns/decisions:** No changes to `message-feed.tsx` or any CSS. The fix is entirely in config.
**Gotchas:** None.
---

## T-049: Fix SIGPIPE in trim_handoff that kills every ticket run
**Date:** 2026-04-19
**Built:** Replaced `echo "$content" | grep/head` pipelines in `trim_handoff` with direct file reads (`grep "$file"` / `head -n N "$file"`). This eliminates the SIGPIPE that killed every run when `head` closed the pipe early on large HANDOFF.md files under `set -euo pipefail`. Also removed the intermediate `content` variable that held the entire file in memory.
**Files changed:**
- `scripts/run-tickets.sh` — `trim_handoff`: removed `content` variable, replaced `echo "$content" | grep` with `grep "$file"`, replaced `echo "$content" | head` with `head -n "$((line_num - 1))" "$file"`
**Patterns/decisions:** Root fix is to read from the file directly rather than piping a shell variable — `grep` and `head` on real files never cause SIGPIPE to propagate through `pipefail`.
**Gotchas:** None.
---

## T-048: Trim handoff context to one entry
**Date:** 2026-04-19
**Built:** Updated `trim_handoff` in `scripts/run-tickets.sh` to return only the most recent handoff entry instead of the last 5. Changed the guard threshold from `<= 5` to `<= 1` and updated the `sed -n '6p'` to `sed -n '2p'` so it cuts at the second `## T-` header. No doc changes were needed — neither ENGINEERING.md nor ENGINEERING_ZOOMED.md mentioned the "5 entries" figure explicitly.
**Files changed:**
- `scripts/run-tickets.sh` — `trim_handoff` function: updated comments and changed count threshold from 5→1, grep target line from 6→2
**Patterns/decisions:** The cut logic works by finding the line number of the Nth `## T-` header and taking everything before it. Changing N from 6 to 2 gives exactly one entry.
**Gotchas:** None.
---

## T-047: Remove defensive lockfile check from run-tickets.sh
**Date:** 2026-04-19
**Built:** No-op ticket — the defensive `if [ -f "$LOCK_FILE" ]; then exit 1; fi` check was already absent from `scripts/run-tickets.sh`. T-046 must have been committed in the correct final state. The script already has only the `trap 'rm -f "$LOCK_FILE"' EXIT` line for lockfile cleanup, which is the intended design.
**Files changed:** `docs/tickets/T-047-fix-script-insta-exit.md` — filled in `## Changes` section.
**Patterns/decisions:** Verified by reading the script — lines 13–16 show `LOCK_FILE` assignment and `trap`, no defensive check present.
**Gotchas:** If runs are still dying instantly, the cause is elsewhere — check that the API is actually writing the lockfile before spawn and that the script path resolved by `dialocusRoot()` is correct.
---

## T-046: Runtime script distribution + lockfile race fix
**Date:** 2026-04-19
**Built:** Dialocus now owns `scripts/run-tickets.sh` as the single canonical copy. Before each ticket run, the API reads the canonical script from dialocus's repo root (resolved via `import.meta.url` — four levels up from `packages/api/src/routes/server.ts`) and writes it to `<projectDir>/scripts/run-tickets.sh`, so managed projects always run the latest version without committing the file. The four managed projects (peerwise, quickcam, pactful, studio) had the script untracked (`git rm --cached`) and added to `.gitignore`. Fixed the lockfile race condition: the API now creates `logs/.running` before spawning the bash process (previously the script created it, leaving a ~1–2 s window where `isRunning` was false after the run request). The script retains a defensive lock check for direct invocation and still removes the lock via `trap ... EXIT`. Also fixed the UI polling interval to drop to 2s when `isRunning` is true (previously it only polled fast when a ticket had an active phase, missing the window between run start and first status write).
**Files changed:**
- `packages/api/src/routes/server.ts` — added `dialocusRoot()` helper using `import.meta.url`; `POST /tickets/run` now copies canonical script, creates lockfile before spawn, cleans up lock on spawn error
- `scripts/run-tickets.sh` — removed `touch "$LOCK_FILE"` (API creates it); updated comment; kept defensive check and `trap`
- `packages/app/src/components/project-settings.tsx` — `refetchInterval` now uses `data?.isRunning || hasActivePhase ? 2000 : 5000`
- `PRODUCT.md`, `PRODUCT_ZOOMED.md`, `ENGINEERING.md`, `ENGINEERING_ZOOMED.md` — documented script distribution model, lockfile ownership change, `.gitignore` convention
- `.gitignore` in peerwise, quickcam, pactful, studio — added `scripts/run-tickets.sh`
**Patterns/decisions:** `dialocusRoot()` uses `fileURLToPath(import.meta.url)` + four `..` traversals — brittle if the file moves, but explicit and fast. The canonical script is read fresh on every run call (no caching) so hot changes to `run-tickets.sh` in dialocus take effect immediately on the next run. The copy is skipped if source === destination paths (dialocus running its own tickets). `writeFile` uses `{ mode: 0o755 }` so the script is executable without a separate `chmod`.
**Gotchas:** The `mkdir` import was already present as `mkdirSync` (sync, from `node:fs`) but the new code uses the async `mkdir` from `node:fs/promises` — both are imported, they don't conflict. The managed project commits were made without `--gpg-sign` (standard for these repos); the committer identity showed as the system default (Neal Williams / local hostname) which is expected.
---

## T-045: Upgrade chat agent model to opus
**Date:** 2026-04-19
**Built:** Updated both Claude CLI invocations in `claude-runner.ts` to use `claude-opus-4-7` instead of `sonnet`.
**Files changed:**
- `packages/api/src/claude-runner.ts` — model string changed at lines 57 and 330
**Patterns/decisions:** No behavioral changes — model string update only.
**Gotchas:** None.
---

## T-044: Ticket run state, lock, and log access fixes
**Date:** 2026-04-12
**Built:** Added a lockfile mechanism to prevent concurrent ticket runs, surfaced global run state in the UI, and fixed two log-access regressions from T-043. `run-tickets.sh` now creates `logs/.running` at startup and removes it via `trap EXIT`; the API checks this file before spawning a new run (409 if locked) and returns `isRunning` on every queue response. The UI disables Run buttons and shows "Running..." when a run is active; a "⚠ Run in progress / Force Unlock" row appears while locked. Force Unlock calls `DELETE /api/projects/:id/tickets/run-lock`. `hasRun` now includes `ticket.completed` so completed tickets (with no status JSON from before T-043) open the progress modal rather than the editor. Row click was changed to always open the editor; a small document-lines icon button on each "has run" row opens the progress modal separately.
**Files changed:**
- `scripts/run-tickets.sh` — lockfile create + `trap EXIT` remove at top of script
- `packages/api/src/routes/server.ts` — `isRunning` check in queue endpoint; 409 guard in run endpoint; new `DELETE /api/projects/:id/tickets/run-lock` endpoint
- `packages/app/src/api.ts` — updated `ticketQueue` return type to include `isRunning`; added `runLockDelete` method
- `packages/app/src/components/project-settings.tsx` — `runLockDeleteMutation`; buttons use `isRunning || isPending`; force unlock UI; `hasRun` includes `ticket.completed`; row click always opens editor; progress icon button for `hasRun` tickets
- `PRODUCT.md`, `PRODUCT_ZOOMED.md`, `ENGINEERING.md`, `ENGINEERING_ZOOMED.md` — documented lockfile, force unlock, run state machine, `hasRun` logic
**Patterns/decisions:** The lockfile trap uses `EXIT` (not just `SIGTERM`) — covers normal exit, uncaught errors, and most signals. Doesn't survive `kill -9` or reboot, which is why Force Unlock exists. The `DELETE /run-lock` endpoint returns 404 when no lock exists rather than 200 — makes it explicit whether a lock was actually present. The `isRunning` check in the run endpoint is a second line of defense (the lockfile in the script is the primary guard); both are needed because the API can be called directly without going through the UI.
**Gotchas:** The `refetchInterval` for the queue is driven by active per-ticket phases, not `isRunning` — a run with no current ticket phase changes (e.g. between tickets) may briefly show stale `isRunning: true` at 5s intervals rather than 2s. Acceptable since the lock won't flip unexpectedly.
---

## T-043: Ticket run progress UI
**Date:** 2026-04-09
**Built:** Added real-time run visibility to the ticket system. `run-tickets.sh` now writes a structured `<ticketId>-status.json` at each phase transition (coding → testing → done/failed) and routes coding agent output to per-step log files (`<ticketId>-coding-N.log`) and QA agent output to `<ticketId>-testing-N.log`. Two new API endpoints read these files. The ticket table now shows live status badges (Coding/Testing/Done/Failed with iteration count) with 2-second polling when any ticket is active. Clicking a ticket that has run opens a two-panel modal: left sidebar lists steps with colored status dots, right panel shows the selected step's log in a `<pre>` block with auto-scroll while the step is running. Tickets with no run history still open the editor on click.
**Files changed:**
- `scripts/run-tickets.sh` — `run_status_reset/add_step/set_last/write` helpers; status writes at every phase transition; per-step log files for coding and testing agents; QA log renamed from `-qa-N.log` to `-testing-N.log`
- `packages/api/src/routes/server.ts` — `GET /tickets/:ticketId/run-status`, `GET /tickets/:ticketId/run-log/:stepId`; updated queue endpoint to include `runStatus` per ticket; strips `❌` prefix from filenames in queue parser
- `packages/app/src/api.ts` — `RunStep` type; `ticketRunStatus` and `ticketRunLog` methods; updated `ticketQueue` return type to include `runStatus`
- `packages/app/src/components/project-settings.tsx` — removed old `progressData` query; added `runStatus`/`logData` queries; `selectedStepId` state; step auto-select effect; auto-scroll ref; two-panel run modal replacing the old single-pane progress modal; richer status badges in ticket table
- `ENGINEERING.md` — updated QA Loop subsystem description
- `ENGINEERING_ZOOMED.md` — documented status JSON shape, log file naming, new API endpoints
**Patterns/decisions:** The `refetchInterval` callback in `useQuery` receives `(query) => number | false` — you can't reference the `data` variable from the same `useQuery` call directly (circular inference). Use `query.state.data as ExplicitType` instead. The `run_status_*` helpers use a global bash array `RUN_STEPS` — safe because tickets run sequentially, never in parallel. Queue parser now strips both `✅` and `❌` prefixes from filenames.
**Gotchas:** The old `ticketProgress` API endpoint (`GET /:ticketId/progress`) and `ticketProgress` client method are still in place (not removed) — they're unused by the UI but harmless. The old `${ticket_id}-progress.log` file is no longer written; the per-step coding logs replace it.
---

## T-042: Sync TEST_SETUP_INSTRUCTIONS.md to project directories
**Date:** 2026-04-09
**Built:** Added `testSetupInstructionsMd` as a new global config field. On sync, each project directory now receives a `TEST_SETUP_INSTRUCTIONS.md` file with instructions for creating the `TEST_SETUP.md` that the QA runner reads. A new `StandardsSection` in Global Settings lets users view and edit the instructions content. Follows the exact same pattern as `frontendMd` → `FRONTEND.md` and `backendMd` → `STANDARDS.md`.
**Files changed:**
- `packages/shared/src/schemas/global-config.ts` — added `testSetupInstructionsMd` to both schemas
- `packages/api/src/routes/sync.ts` — writes `TEST_SETUP_INSTRUCTIONS.md` when field is set
- `packages/api/src/routes/global-config.ts` — added `testSetupInstructionsMd: ''` to lazy-init fallback
- `packages/app/src/components/global-settings.tsx` — widened `field` union; added `<StandardsSection>` entry
- `ENGINEERING.md` — updated Sync subsystem description
- `docs/tickets/T-042-sync-test-setup-instructions.md` — filled in `## Changes`
**Patterns/decisions:** The Zod `.default('')` handles schema parsing, but `getConfig` returns a hardcoded object when no MongoDB doc exists — that object must also include the new field or TypeScript will reject it. The default content (the full instructional markdown) is meant to be set by the user in Global Settings, not hardcoded as a Zod default, since it would be a very long string in the schema file.
**Gotchas:** The field defaults to `''` (empty string), so `TEST_SETUP_INSTRUCTIONS.md` is only written to project directories when the user has populated the field in Global Settings and saved it. This is intentional — same behavior as `frontendMd` and `backendMd`.
---

## T-041: QA test loop in run-tickets.sh
**Date:** 2026-04-09
**Built:** Added a full QA verification loop to `scripts/run-tickets.sh`. After the coding agent finishes, the script extracts `## QA Flows` from the ticket, checks the dev server is up (via `fePort` from MongoDB), and runs a Claude QA agent that navigates the app with the gstack browser tool. If the QA agent outputs `RESULT: FAIL`, the script assembles a retry prompt with the original ticket + current git diff + accumulated failures and reruns the coding agent. This repeats up to 5 iterations. Commit only happens after QA passes. Tickets that exhaust all retries are marked ❌ in the queue and the script exits 1.
**Files changed:**
- `scripts/run-tickets.sh` — `assemble_prompt` footer, `next_ticket` (skip ❌), `mark_failed`, `extract_qa_flows`, `check_server_running`, `run_qa_agent`, `assemble_retry_prompt`, QA loop in `run_ticket`
- `ENGINEERING.md` — added QA Loop to Key Subsystems
- `ENGINEERING_ZOOMED.md` — added QA Loop section
- `docs/tickets/T-041-qa-test-loop-in-run-tickets.md` — filled in `## Changes`
**Patterns/decisions:** `QA_APP_URL` is set as a global bash variable inside `check_server_running` (no `local` declaration) so `run_qa_agent` can read it. The server check returns 1 (skip) when mongosh can't find the port, but dies when the port is found but curl fails — intentionally stricter when we know a server should be there. Accumulated failures are always the full QA output, not just summaries, so the retry coding agent has maximum context.
**Gotchas:** No TypeScript changes; tsc check not needed. The `local` keyword in `run_ticket` for `MAX_ITERATIONS`, `iteration`, and `accumulated_failures_file` is fine because they're used in the same function scope. The `QA_APP_URL` global works because `check_server_running` is always called before `run_qa_agent` in the same shell process.
---

## T-040: QA Flows Template + TEST_SETUP.md
**Date:** 2026-04-09
**Built:** Added a `## QA Flows` section to the ticket template and created `TEST_SETUP.md` at the repo root. The QA Flows section sits between `## Doc Changes` and `## Changes` in the template and includes an HTML comment explicitly telling the coding agent not to implement anything from it — it's instructions for a separate gstack QA agent that runs after implementation. `TEST_SETUP.md` covers how to start the app, authentication (none), key navigation paths, and QA-specific notes (MongoDB persistence, agent response latency, hot reload).
**Files changed:**
- `docs/tickets/TEMPLATE.md` — added `## QA Flows` section
- `TEST_SETUP.md` — created at repo root
- `docs/tickets/T-040-qa-flows-template-and-test-setup.md` — filled in `## Changes` section
**Patterns/decisions:** The HTML comment in `## QA Flows` is intentionally strong — "do not write test files, test utilities, or test infrastructure" — because a coding agent seeing a list of flows might otherwise try to implement them as Playwright or Vitest tests.
**Gotchas:** None. No TypeScript changes; no tsc check needed.
---

## T-039: Lexome Project Docs
**Date:** 2026-04-08
**Built:** Wrote the four standard context documents for the lexome project at `/Users/neal/workspace/lexome/`. Explored the codebase thoroughly first — key finding is that the existing PRODUCT.md described a GraphQL/Prisma/PostgreSQL stack that's been fully replaced with Fastify/MongoDB/Mongoose. The epub-parser migration is infrastructure-complete (all 7 steps done) but needs two background tasks run before the new reader activates.
**Files changed:**
- `/Users/neal/workspace/lexome/PRODUCT.md` — overwritten (corrected stale stack, current state, known issues)
- `/Users/neal/workspace/lexome/PRODUCT_ZOOMED.md` — created new (enhancement patch system, anchoring, personal enhancement awkwardness, auth, storage, stubs)
- `/Users/neal/workspace/lexome/ENGINEERING.md` — created new (monorepo, stack, subsystems, how to run)
- `/Users/neal/workspace/lexome/ENGINEERING_ZOOMED.md` — created new (Mongoose patterns, route auth hooks, patch internals, EPUB parser, state management, sharp edges)
- `docs/tickets/T-039-lexome-project-docs.md` — filled in `## Changes` section
**Patterns/decisions:** Docs are written for future agents that will make code changes — focused on non-obvious decisions, sharp edges, and things that would cause wrong assumptions (especially the stale CLAUDE.md in `packages/server/` that still says GraphQL/Prisma).
**Gotchas:** `userDataStore` and the personal enhancement system are partially redundant — they both track personal reading data. This needs reconciliation before building offline/sync features. No tsc check needed (pure documentation, no TypeScript changes).
---

## T-038: File Attachments in Chat
**Date:** 2026-04-08
**Built:** Full file attachment feature. Users can attach images (png/jpeg/gif/webp) and PDFs to chat messages via a paperclip button, drag-and-drop, or clipboard paste. Files are saved to `<projectDir>/.dialocus/uploads/<threadId>/<uuid>-<filename>` via a new `POST /api/threads/:id/upload` multipart endpoint. Attachment paths are injected into the Claude prompt so the agent reads them with its `Read` tool before responding. Attachments are stored on user messages in MongoDB and displayed in the message feed. The uploads directory is cleaned up when a thread is deleted.
**Files changed:**
- `packages/shared/src/schemas/thread.ts` — `AttachmentSchema`, `Attachment` type; optional `attachments` on `MessageSchema` + `SendMessageSchema`
- `packages/api/package.json` — added `@fastify/multipart`
- `packages/api/src/index.ts` — registered multipart plugin
- `packages/api/src/routes/threads.ts` — `POST /api/threads/:id/upload`; delete cleanup
- `packages/api/src/claude-runner.ts` — `attachments` in `RunClaudeOptions` + prompt injection
- `packages/api/src/routes/chat.ts` — passes attachments through to runClaude + user message
- `packages/app/src/api.ts` — `chatApi.upload`; `attachments` param on `chatApi.send`
- `packages/app/src/hooks/useThreadChat.ts` — `attachments` param on `sendMessage`
- `packages/app/src/components/composer.tsx` — full rewrite with attachment UI
- `packages/app/src/components/message-panel.tsx` — `threadId` prop, attachments in handleSend
- `packages/app/src/components/message-feed.tsx` — renders attachment filenames below message
- `ENGINEERING.md`, `ENGINEERING_ZOOMED.md`, `PRODUCT.md` — docs updated
- `docs/tickets/T-038-file-attachments.md` — `## Changes` filled in
**Patterns/decisions:** Composer manages pending attachments as local state with short UUID ids to avoid index-matching bugs across async updates. Upload happens immediately on file selection/drop/paste — not deferred to send. Send is blocked while any upload is in-flight.
**Gotchas:** The `@fastify/multipart` plugin must be registered before route handlers that call `req.file()`. Ensure it stays above route registrations in `index.ts`.
---

## T-037: Enforce Standards Reading in Tech-Lead Prompt
**Date:** 2026-04-08
**Built:** Two prompt changes in `packages/api/src/claude-runner.ts`. `DEV_FLOW_REMINDER` now requires explicit dialogue before writing any ticket, with a narrow exception only when the user explicitly instructs otherwise. The `tech-lead` `modePrompt` now mandates reading `STANDARDS.md` before speccing any work and `FRONTEND.md` before speccing any UI work.
**Files changed:**
- `packages/api/src/claude-runner.ts` — updated `DEV_FLOW_REMINDER` and tech-lead `modePrompt`
- `docs/tickets/T-037-inject-standards-into-agent-prompt.md` — filled in `## Changes` section
**Patterns/decisions:** Prompt-only change; no product or engineering architecture impact.
**Gotchas:** None.
---

## T-036: Dev server log capture and UI access
**Date:** 2026-04-01
**Built:** Dev server stdout+stderr are now captured to `<projectDir>/logs/dev-server.log` on each start (overwrite, not append). The log path is stored in a `devServerLogPaths` Map and exposed via `getDevServerLogPath(projectId)`. A new `GET /api/projects/:id/server/logs` endpoint reads the file and returns `{ content: string }`. The chat route looks up the log path before calling `runClaude` and passes it as `devServerLogPath`; `buildClaudeArgs` injects a note into the agent prompt when the server is running. The frontend adds a Logs button (disabled when server is stopped) and a modal with a Refresh button in the dev server section of project settings.
**Files changed:**
- `packages/api/src/routes/server.ts` — added `devServerLogPaths` map; fd-passing pattern for log capture; `getDevServerLogPath` export; `GET /api/projects/:id/server/logs` endpoint
- `packages/api/src/claude-runner.ts` — added `devServerLogPath` to `RunClaudeOptions` and `buildClaudeArgs`; injects prompt note when log path is present
- `packages/api/src/routes/chat.ts` — imports `getDevServerLogPath`, looks up log path per request, passes to `runClaude`
- `packages/app/src/api.ts` — added `projectsApi.serverLogs`
- `packages/app/src/components/project-settings.tsx` — added `logsModalOpen` state, `serverLogs` query, Logs button, and log viewer modal with Refresh
- `ENGINEERING.md` — added dev server logs to key subsystems
- `ENGINEERING_ZOOMED.md` — documented `devServerLogPaths`, fd-passing pattern, `getDevServerLogPath`, prompt injection
**Patterns/decisions:** The log path is looked up fresh on every message (not stored per thread), so the prompt note fires whenever the server is running at call time. The Logs button is disabled when both ports are not running — no need to fetch stale logs when the server is stopped (though the endpoint will still return the last log file if it exists).
**Gotchas:** `closeSync(fd)` must be called after `spawn` — the parent process doesn't need to hold the fd open; the child process holds it. Calling `unref()` on the child is still required so the parent process isn't kept alive.
---

## T-035: Thread Context Compression
**Date:** 2026-03-31
**Built:** Full thread compression feature. Backend: `summarizeMessages(messages, cwd)` one-shot Claude utility in `claude-runner.ts`; `POST /api/threads/:id/compress` route that summarizes older messages, forks a new thread, and archives the original; `priorMessages` context injection in `buildClaudeArgs` for the first message to a compressed thread. Frontend: `threadsApi.compress` API call; compress button (`Layers` icon) in `Composer` with spinner state; `compressMutation` in `MessagePanel` that navigates to the new thread on success.
**Files changed:**
- `packages/api/src/claude-runner.ts` — added `formatMessagesAsText`, `extractTextFromStreamEvent`, `summarizeMessages`; updated `buildClaudeArgs` and `RunClaudeOptions` to accept `priorMessages`; updated `runClaude` to pass `priorMessages`
- `packages/api/src/routes/threads.ts` — added `POST /api/threads/:id/compress`
- `packages/api/src/routes/chat.ts` — capture `priorMessages` before user message push, pass to `runClaude`
- `packages/app/src/api.ts` — added `threadsApi.compress`
- `packages/app/src/components/composer.tsx` — added `onCompress`, `isCompressing`, `canCompress` props and compress button
- `packages/app/src/components/message-panel.tsx` — added `compressMutation`, `useNavigate`, wired compress props to `Composer`
**Patterns/decisions:** `summarizeMessages` is a side-effect-free function (no publishEvent, no DB writes) — uses a minimal `extractTextFromStreamEvent` helper instead of the main `handleStreamEvent` to avoid that coupling. The compress button only appears in the non-empty thread view (not on empty thread). Context injection fires only when `sessionId === null && priorMessages.length > 0` — standard new threads have no prior messages so they're unaffected.
**Gotchas:** Doc files (PRODUCT.md, PRODUCT_ZOOMED.md, ENGINEERING_ZOOMED.md) were already updated before this agent ran — they reflect the T-035 feature correctly.
---

## T-034: Add doc update instruction to tech-lead system prompt
**Date:** 2026-03-31
**Built:** Updated the `modePrompt` for `tech-lead` mode in `claude-runner.ts` to append the ticket template reference and mandatory doc update requirement. The prompt now instructs the tech-lead agent to use `docs/tickets/TEMPLATE.md` as the base when writing tickets and that the `## Doc Changes` and `## Changes` sections are mandatory.
**Files changed:**
- `packages/api/src/claude-runner.ts` — updated tech-lead modePrompt to include ticket template and doc update instructions
**Patterns/decisions:** Change is isolated to the `--append-system-prompt` string; no CLAUDE.md or MongoDB templates touched.
**Gotchas:** None.
---

## T-033: Create ticket template
**Date:** 2026-03-31
**Built:** Created `docs/tickets/TEMPLATE.md` — the base format for all new tickets. The template bakes a `## Doc Changes` section into every ticket so executing agents always see the requirement to update PRODUCT.md, PRODUCT_ZOOMED.md, ENGINEERING.md, and ENGINEERING_ZOOMED.md. Includes a required `## Changes` section for agents to fill in before closing.
**Files changed:**
- `docs/tickets/TEMPLATE.md` — created; ticket template with Doc Changes and Changes sections
**Patterns/decisions:** Template is the only change per ticket scope. No CLAUDE.md or other files touched.
**Gotchas:** None.
---

## T-032: Project delete — replace confirm() with shadcn Dialog
**Date:** 2026-03-31
**Built:** Replaced `window.confirm()` on project deletion with a proper shadcn-style confirmation Dialog. Installed `@radix-ui/react-dialog`. Created `packages/app/src/components/ui/dialog.tsx` with the standard shadcn exports. In `project-sidebar.tsx`, added `deleteTargetId` state to `ProjectSidebar`, renamed `onDelete` to `onDeleteRequest` on `ProjectItem`, and render the Dialog once at the sidebar level (not per project).
**Files changed:**
- `packages/app/src/components/ui/dialog.tsx` — created; thin shadcn-style Dialog wrapper over @radix-ui/react-dialog
- `packages/app/src/components/project-sidebar.tsx` — replaced confirm() with Dialog, renamed prop onDelete → onDeleteRequest
**Patterns/decisions:** Dialog is rendered once in ProjectSidebar (not inside ProjectItem) to keep the mutation and state co-located. The `deleteTarget` name lookup is done by finding the project in the already-loaded `projects` array. `DialogTrigger` is not used — the dialog is controlled via `open`/`onOpenChange`.
**Gotchas:** None.
---

## T-031: Thread delete — remove confirm dialog
**Date:** 2026-03-31
**Built:** No-op. T-030 already removed the `confirm()` wrapper from the thread delete button in project-sidebar.tsx. The delete handler calls `deleteThreadMutation.mutate(thread.id)` directly with no confirmation dialog.
**Files changed:** None.
**Patterns/decisions:** Thread delete is immediate with no confirmation. Project delete still has a `confirm()` dialog (out of scope for this ticket).
**Gotchas:** None.
---

## T-030: Sidenav action button sizing
**Date:** 2026-03-31
**Built:** Replaced bare `+` and `x` text characters on project/thread sidenav rows with icon buttons using lucide-react `Plus` and `X` icons. All buttons are now `w-5 h-5` with `flex items-center justify-center rounded` and appropriate hover states. Also removed the `confirm()` dialog from thread delete (T-031 requirement folded in). Installed `lucide-react` in the app package.
**Files changed:**
- `packages/app/src/components/project-sidebar.tsx` — added lucide-react import, replaced text buttons with icon buttons
**Patterns/decisions:** Used `hidden group-hover:flex` (not `group-hover:block`) so flex centering works on the icon buttons.
**Gotchas:** None.
---

## T-029: Fix stop button props in active threads
**Date:** 2026-03-31
**Built:** Fixed the stop button never appearing when a thread already has messages. The `onStop` and `isStreaming` props were being passed to `<Composer>` in the empty-thread render path but omitted in the main thread render path (line 129 of message-panel.tsx). Added both props to the main path so the stop button appears consistently during streaming regardless of thread state.
**Files changed:**
- `packages/app/src/components/message-panel.tsx` — added `onStop={handleStop}` and `isStreaming={isStreaming}` to the Composer in the main thread render path
**Patterns/decisions:** No structural changes — single-line fix matching the already-correct empty-thread path.
**Gotchas:** None.
---

## T-027: Stop message
**Date:** 2026-03-31
**Built:** Added the ability to stop a streaming Claude response. Backend: changed `activeProcesses` from `Set<ChildProcess>` to `Map<string, ChildProcess>` keyed by turnKey, added `stopTurn` function that kills the process, nulls `claudeSessionId`, pops the last user message, and publishes a `done` event. Added `POST /api/threads/:id/stop` endpoint. Frontend: added `chatApi.stop`, exposed `stopTurn` from `useThreadChat` hook, wired up a stop button in Composer that appears to the right of the textarea during streaming. Stopping invalidates the thread query so the optimistic user message gets cleared.
**Files changed:**
- `packages/api/src/claude-runner.ts` — changed `activeProcesses` to Map, added `stopTurn` export
- `packages/api/src/routes/chat.ts` — added `POST /api/threads/:id/stop` endpoint
- `packages/shared/src/schemas/thread.ts` — added `StopMessageSchema`
- `packages/app/src/api.ts` — added `stop` method to `chatApi`
- `packages/app/src/hooks/useThreadChat.ts` — added `stopTurn` to hook return
- `packages/app/src/components/message-panel.tsx` — wired up `handleStop`, passes `onStop`/`isStreaming` to Composer
- `packages/app/src/components/composer.tsx` — added `onStop`/`isStreaming` props, renders stop button when streaming
**Patterns/decisions:** Stop button sits to the right of the textarea (flex row with gap). Textarea remains editable during streaming. The `disabled` prop on textarea was removed so users can type while streaming.
**Gotchas:** None.
---

## T-026: Ticket editor modal
**Date:** 2026-03-30
**Built:** Added a ticket editor modal that opens when clicking a ticket row in the queue. Backend: three new endpoints in server.ts — GET/PUT/DELETE for individual ticket files, with PUT supporting rename (updates queue.txt) and DELETE cleaning up queue.txt. Frontend: clicking a ticket row opens a modal with an editable filename field, MarkdownEditor for content, and Delete/Cancel/Save buttons. Delete confirms via window.confirm. Save/delete invalidate the ticket queue query.
**Files changed:**
- `packages/api/src/routes/server.ts` — added `writeFile`/`unlink` imports, added GET/PUT/DELETE ticket endpoints
- `packages/app/src/api.ts` — added `ticketContent`, `ticketSave`, `ticketDelete` methods
- `packages/app/src/components/project-settings.tsx` — added editor state/queries/mutations, made ticket rows clickable with hover, added ticket editor modal
**Patterns/decisions:** Reuses existing MarkdownEditor component. Modal follows same pattern as progress modal (fixed overlay, backdrop click to close). Fastify static routes (`/tickets/queue`, `/tickets/run`) take precedence over parametric (`/tickets/:filename`).
**Gotchas:** None.
---

## T-025: Fix project directory field mismatch
**Date:** 2026-03-30
**Built:** Renamed `workingDirectory` to `directory` in MongoDB for all 5 projects so the DB field matches the shared schema. Removed the `workingDirectory ?? directory` fallback in the doc read/write endpoints.
**Files changed:**
- `packages/api/src/routes/projects.ts` — removed `workingDirectory` fallback on lines 74 and 103
**Patterns/decisions:** DB migration via mongosh `updateMany` with aggregation pipeline to copy then unset the old field. No code-level migration needed since the schema already used `directory`.
**Gotchas:** None.
---

## T-024: Run tickets from UI
**Date:** 2026-03-29
**Built:** Added "Run Next" and "Run All" buttons to the Tickets subtab so users can trigger ticket execution from the UI. Added a new `POST /api/projects/:id/tickets/run` endpoint that looks for `scripts/run-tickets.sh` in the project directory and spawns it in fire-and-forget mode. The frontend buttons disable when no pending tickets exist or while a mutation is in-flight.
**Files changed:**
- `packages/api/src/routes/server.ts` — added `access` import, added `/tickets/run` POST endpoint
- `packages/app/src/api.ts` — added `runTickets` method to `projectsApi`
- `packages/app/src/components/project-settings.tsx` — added `runTicketsMutation`, added Run Next/Run All button row above the ticket queue table
**Patterns/decisions:** Follows existing fire-and-forget spawn pattern (detached, unref'd, stdio ignored). No process tracking — existing queue polling handles visibility. Button style matches Dev Server Start/Stop buttons.
**Gotchas:** None.
---

## T-023: Taller chat input
**Date:** 2026-03-29
**Built:** Increased the chat input textarea height from 3 rows to 6 rows in the Composer component, making it roughly twice as tall for better usability.
**Files changed:**
- `packages/app/src/components/composer.tsx` — changed `rows={3}` to `rows={6}` on the textarea element
**Patterns/decisions:** Single prop change, no structural modifications needed.
**Gotchas:** None.
---

## T-022: Tickets subtab in project settings
**Date:** 2026-03-29
**Built:** Moved the ticket queue table and progress modal out of the Overview tab into its own "Tickets" subtab in project settings. Added 'tickets' to the SettingsTab type and a new tab button between Overview and Context. The Overview tab now only contains project name, directory, ports, dev server controls, and action buttons.
**Files changed:**
- `packages/app/src/components/project-settings.tsx` — added 'tickets' to SettingsTab type, added Tickets tab button, moved ticket queue and progress modal into new tickets tab block
**Patterns/decisions:** Ticket-related queries (`ticketQueue`, `progressTicketId`, `progressData`) remain at component top level so they're available regardless of active tab. The progress modal renders inside the tickets tab block.
**Gotchas:** None.
---

## T-021: Add combined dev script to studio (divyer)
**Date:** 2026-03-29
**Built:** Added a combined `dev` script to studio's root `package.json` using `concurrently` to start both the Vite frontend (port 3010) and tsx backend (port 3011) simultaneously. Renamed existing `dev` to `dev:fe` and `dev:server` to `dev:be` for cross-repo consistency. Installed `concurrently` as a dev dependency.
**Files changed:**
- `/Users/neal/workspace/studio/package.json` — updated scripts (`dev`, `dev:fe`, `dev:be`), added `concurrently` to devDependencies
**Patterns/decisions:** Used `-k` flag to kill all processes when one exits, `-n fe,be` and `-c cyan,yellow` for colored labeled output. Script naming (`dev:fe`/`dev:be`) matches the convention used across other repos.
**Gotchas:** Pre-existing `tsc --noEmit` errors in `src/app/dashboard/assets/page.tsx` and `src/app/dashboard/professional/components/client-assets-modal.tsx` (missing modules `agent-mode-modal`, `use-voice`, and `exportClientAssets`) — not related to this change.
---

## T-020: Add combined dev script to pactful
**Date:** 2026-03-29
**Built:** Added a combined `dev` script to pactful's root `package.json` using `concurrently` to start both the Vite frontend (port 3040) and tsx backend (port 3041) simultaneously. Added standardized `dev:fe` and `dev:be` script names while keeping existing `dev:app` and `dev:api` as aliases. Installed `concurrently` as a dev dependency.
**Files changed:**
- `/Users/neal/workspace/pactful/package.json` — added `dev`, `dev:fe`, `dev:be` scripts; added `concurrently` to devDependencies
**Patterns/decisions:** Used `-k` flag to kill all processes when one exits, `-n fe,be` and `-c cyan,yellow` for colored labeled output. Script naming (`dev:fe`/`dev:be`) matches the convention used across other repos. Kept `dev:app`/`dev:api` aliases for backward compatibility.
**Gotchas:** Root-level `tsc --noEmit` has pre-existing JSX config errors in the app package (not related to this change). Per-package typecheck passes clean.
---

## T-019: Add combined dev script to quickcam
**Date:** 2026-03-29
**Built:** Added a combined `dev` script to quickcam's root `package.json` using `pnpm --parallel -r run dev` to start both the Vite frontend (port 3070) and tsx backend (port 3071) simultaneously. Added standardized `dev:fe` and `dev:be` script names while keeping existing `dev:app` and `dev:api` as aliases. No new dependencies needed — pnpm's `--parallel` flag handles concurrency.
**Files changed:**
- `/Users/neal/workspace/quickcam/package.json` — added `dev`, `dev:fe`, `dev:be` scripts
**Patterns/decisions:** Used pnpm's built-in `--parallel` flag (matches dialocus pattern). Kept `dev:app`/`dev:api` aliases for backward compatibility.
**Gotchas:** None.
---

## T-018: Add combined dev script to peerwise
**Date:** 2026-03-29
**Built:** Added a combined `dev` script to peerwise's root `package.json` using `concurrently` to start both the Vite frontend (port 3050) and tsx backend (port 3051) simultaneously. Renamed existing `dev` to `dev:fe` and `dev:server` to `dev:be` for cross-repo consistency. Installed `concurrently` as a dev dependency.
**Files changed:**
- `/Users/neal/workspace/peerwise/package.json` — updated scripts (`dev`, `dev:fe`, `dev:be`), added `concurrently` to devDependencies
**Patterns/decisions:** Used `-k` flag to kill all processes when one exits, `-n fe,be` and `-c cyan,yellow` for colored labeled output. Script naming (`dev:fe`/`dev:be`) matches the convention used across other repos.
**Gotchas:** None.
---

## T-017: Dual-port server management
**Date:** 2026-03-29
**Built:** Upgraded the project model from a single `port` field to separate `fePort` / `bePort` fields for independent frontend and backend server health monitoring. Updated the schema (shared), API routes (status returns `{ fe: { running, port }, be: { running, port } }`, start uses `npm run dev` and kills stale processes on both ports, stop kills both ports), the API client type, and the frontend UI (two port inputs side by side, two independent status dots showing "FE :3060" / "BE :3061" style, stop button enabled when either server is running).
**Files changed:**
- `packages/shared/src/schemas/project.ts` — replaced `port` with `fePort` + `bePort` in ProjectSchema and UpdateProjectSchema
- `packages/api/src/routes/server.ts` — dual-port status check, pre-start kill on both ports, `npm run dev` instead of `npm start`, dual-port stop
- `packages/app/src/api.ts` — updated `serverStatus` return type to dual-port shape
- `packages/app/src/components/project-settings.tsx` — two port inputs, two status dots, updated stop button logic
**Patterns/decisions:** No migration — existing `port` field is simply dropped. The 5 projects will need fePort/bePort set via the UI. Start always kills+restarts (handles stale tsx watch processes).
**Gotchas:** Existing projects with `port` set will need their `fePort`/`bePort` values configured through the settings UI.

## T-016: Sync run-tickets.sh to studio (divyer)
**Date:** 2026-03-29
**Built:** Set up ticket infrastructure in the studio repo. Copied the canonical `scripts/run-tickets.sh` from dialocus to `/Users/neal/workspace/studio/scripts/run-tickets.sh` verbatim. Renamed four existing ticket files to the T-NNN convention (T-001 through T-004) and reformatted `queue.txt` with the standard header. Verified the script is identical via diff and is executable.
**Files changed:**
- `/Users/neal/workspace/studio/scripts/run-tickets.sh` — created (verbatim copy from dialocus)
- `/Users/neal/workspace/studio/docs/tickets/T-001-fix-sidebar-dual-active-tab.md` — renamed from `fix-sidebar-dual-active-tab.md`
- `/Users/neal/workspace/studio/docs/tickets/T-002-temp-add-client-error-detail.md` — renamed from `temp-add-client-error-detail.md`
- `/Users/neal/workspace/studio/docs/tickets/T-003-sentry-error-tracking.md` — renamed from `sentry-error-tracking.md`
- `/Users/neal/workspace/studio/docs/tickets/T-004-remove-in-session-asset-submission.md` — renamed from `remove-in-session-asset-submission.md`
- `/Users/neal/workspace/studio/docs/tickets/queue.txt` — reformatted with standard header and T-NNN filenames
**Patterns/decisions:** Ticket files were untracked in studio's git, so plain `mv` was used instead of `git mv`. Verbatim copy of run-tickets.sh, no modifications.
**Gotchas:** None.
---

## T-015: Sync run-tickets.sh to pactful
**Date:** 2026-03-29
**Built:** Copied the canonical `scripts/run-tickets.sh` from dialocus to `/Users/neal/workspace/pactful/scripts/run-tickets.sh` verbatim. Verified the file is executable and that `docs/tickets/queue.txt` in pactful already existed with the standard header. Files confirmed identical via diff.
**Files changed:**
- `/Users/neal/workspace/pactful/scripts/run-tickets.sh` — overwritten with canonical version from dialocus
**Patterns/decisions:** Verbatim copy, no modifications. Pactful queue.txt already had the correct header format.
**Gotchas:** None.
---

## T-014: Sync run-tickets.sh to quickcam
**Date:** 2026-03-29
**Built:** Copied the canonical `scripts/run-tickets.sh` from dialocus to `/Users/neal/workspace/quickcam/scripts/run-tickets.sh` verbatim. Verified the file is executable and that `docs/tickets/queue.txt` in quickcam already exists. Files confirmed identical via diff.
**Files changed:**
- `/Users/neal/workspace/quickcam/scripts/run-tickets.sh` — overwritten with canonical version from dialocus
**Patterns/decisions:** Verbatim copy, no modifications. Quickcam queue.txt already existed with ticket entries.
**Gotchas:** None.
---

## T-013: Sync run-tickets.sh to Peerwise
**Date:** 2026-03-29
**Built:** Copied the canonical `scripts/run-tickets.sh` from dialocus to `/Users/neal/workspace/peerwise/scripts/run-tickets.sh` verbatim. Verified the file is executable and that `docs/tickets/queue.txt` in peerwise already had the standard header. Files confirmed identical via diff.
**Files changed:**
- `/Users/neal/workspace/peerwise/scripts/run-tickets.sh` — overwritten with canonical version from dialocus
**Patterns/decisions:** Verbatim copy, no modifications. Peerwise queue.txt already had the correct header format.
**Gotchas:** None.
---

## T-012: Fix Streaming State — Reload Loss + Cross-Thread Bleed
**Date:** 2026-03-29
**Built:** Fixed two streaming state bugs. (1) Reload losing streaming indicator: `isStreaming` was independent `useState(false)` that ignored `chatStatus` from the WebSocket hook on reconnect. Replaced with `const isStreaming = chatStatus === 'streaming'` derived from `useThreadChat`. (2) Cross-thread bleed: switching threads kept stale `isStreaming=true` from the previous thread. Added `setStatus('idle')` reset in `useThreadChat` when `threadId` changes, and a `useEffect` in `message-panel.tsx` that resets `streamingContent`, `streamError`, and `toolActivity` on thread switch.
**Files changed:**
- `packages/app/src/components/message-panel.tsx` — removed `isStreaming` state, derived it from `chatStatus`, added thread-change reset effect, removed manual `setIsStreaming` calls
- `packages/app/src/hooks/useThreadChat.ts` — added `setStatus('idle')` at start of `threadId` effect to reset before potential reconnect
**Patterns/decisions:** Single source of truth for streaming state is `useThreadChat.status`. Component-level streaming UI state (content, errors, tool activity) is reset via `useEffect` on `threadId` change.
**Gotchas:** None.
---

## T-011: Fix Tool Activity — Correct CLI Event Format
**Date:** 2026-03-29
**Built:** Rewrote tool activity handling in `claude-runner.ts` to match the actual Claude CLI `stream-json` event format. Removed dead code that listened for raw API events (`content_block_start`, `content_block_delta`, `content_block_stop`, `input_json_delta`) which the CLI never emits. Tool activity is now extracted from `assistant` events containing `tool_use` content blocks (name and full input available immediately), and cleared when `user` events with `tool_result` blocks arrive. Removed the `toolState` tracking object that was no longer needed.
**Files changed:**
- `packages/api/src/claude-runner.ts` — removed `toolState` variable and `handleStreamEvent` param, removed `content_block_start/delta/stop` handlers, added tool_use detection in `assistant` handler, added tool_result detection in new `user` handler
**Patterns/decisions:** CLI `stream-json` format delivers complete `assistant` messages with full tool_use blocks (not streamed deltas). Tool name and input are available immediately — no accumulation needed. Tool completion is signaled by `user` events containing `tool_result`, not `content_block_stop`.
**Gotchas:** None.
---

## T-010: Fix Tool Activity Streaming
**Date:** 2026-03-29
**Built:** Fixed two bugs in `claude-runner.ts` that prevented tool activity from streaming to the UI. (1) Added accumulation of `input_json_delta` chunks so tool inputs (file paths, commands) are parsed and sent to the frontend — previously `content_block_start` only had `input: {}`. (2) Guarded `content_block_stop` to only emit `tool-activity done` for `tool_use` blocks, preventing text block completions from clearing tool activity status.
**Files changed:**
- `packages/api/src/claude-runner.ts` — added `toolState` tracking object in `spawnProcess` closure, restructured `handleStreamEvent` to track block types, accumulate `input_json_delta` partials, and conditionally emit done events
**Patterns/decisions:** Tool state (`blockType`, `toolName`, `inputChunks`) is scoped per `spawnProcess` call and passed to `handleStreamEvent`. Multiple `tool-activity` events may be emitted as input JSON accumulates — the frontend already overwrites the display string. No frontend changes needed.
**Gotchas:** None.
---

## T-009: WebSocket + Redis — Decouple Chat from HTTP Lifecycle
**Date:** 2026-03-29
**Built:** Decoupled Claude process from client connection using Redis Streams for event persistence and WebSockets for real-time delivery. Claude processes now run to completion regardless of client state. Events are published to Redis Streams (`thread:<threadId>:events`) and consumed by WebSocket subscribers or the HTTP SSE fallback. On reconnect, clients resume from their last seen event ID via XRANGE replay. Added connection status indicator (green/yellow/red dot) in the UI.
**Files changed:**
- `packages/api/src/redis.ts` — created: Redis connection singleton (ioredis)
- `packages/api/src/claude-runner.ts` — created: extracted Claude spawning from chat.ts, publishes events to Redis Streams instead of writing to reply.raw
- `packages/api/src/ws.ts` — created: WebSocket server using @fastify/websocket, subscribes to Redis Streams, supports resume via lastEventId
- `packages/api/src/routes/chat.ts` — rewritten: HTTP fallback now subscribes to Redis Stream for SSE instead of piping stdout directly; no longer kills Claude on disconnect
- `packages/api/src/index.ts` — updated: registers WebSocket routes, connects/disconnects Redis
- `packages/api/package.json` — added: ioredis, @fastify/websocket
- `packages/app/src/hooks/useThreadSocket.ts` — created: WebSocket client hook with auto-reconnect (exponential backoff, max 5 retries), resume support
- `packages/app/src/components/message-panel.tsx` — rewritten: uses useThreadSocket instead of fetch+SSE, shows connection status dot
- `packages/app/vite.config.ts` — added: /ws proxy for WebSocket
**Patterns/decisions:** Redis Streams chosen over pub/sub for durability — events persist for 24h, enabling replay on reconnect. Subscriber Redis connections are duplicated per-client (blocking XREAD requires dedicated connection). Claude processes spawned with `detached: true` and `unref()` so they survive parent concerns. The `xread` call uses `as any` cast because ioredis types don't have a clean overload for `BLOCK + COUNT + STREAMS` combined.
**Gotchas:** Requires Redis (REDIS_URL env var, default localhost:6379). The ioredis `xread` BLOCK overload typing is incomplete — used `as any` cast as workaround.
---

## T-008: Slim Docs — Pactful
**Date:** 2026-03-29
**Built:** Verified that PRODUCT.md and ENGINEERING.md in the Pactful project (`/Users/neal/workspace/pactful`) were already split into slim overviews + detailed zoomed files. PRODUCT.md (37 lines), PRODUCT_ZOOMED.md (142 lines), ENGINEERING.md (54 lines), ENGINEERING_ZOOMED.md (245 lines) — all already in place. No changes needed.
**Files changed:** None (already done)
**Patterns/decisions:** Same slim/zoomed pattern as T-002 (Dialocus), T-005 (Peerwise), T-006 (QuickCam), T-007 (Divyer). The Pactful project had this split done prior to this ticket.
**Gotchas:** Pre-existing tsc JSX errors in Pactful's TodayPage.tsx — unrelated to this task.
---

## T-007: Slim Docs — Divyer
**Date:** 2026-03-29
**Built:** Verified that PRODUCT.md and ENGINEERING.md in the Divyer project (`/Users/neal/workspace/studio`) were already split into slim overviews + detailed zoomed files in commit `0a5ff68`. PRODUCT.md (45 lines), PRODUCT_ZOOMED.md (148 lines), ENGINEERING.md (52 lines), ENGINEERING_ZOOMED.md (221 lines) — all already in place. No changes needed.
**Files changed:** None (already done in commit 0a5ff68)
**Patterns/decisions:** Same slim/zoomed pattern as T-002 (Dialocus), T-005 (Peerwise), T-006 (QuickCam). The Divyer project had this split done prior to this ticket.
**Gotchas:** None.
---

## T-006: Slim Docs — QuickCam
**Date:** 2026-03-29
**Built:** Fixed the slim/zoomed split for QuickCam. The previous T-006 commit incorrectly made zoomed files identical to the slim files. Restored PRODUCT_ZOOMED.md (117 lines) and ENGINEERING_ZOOMED.md (171 lines) from the detailed rewrites in commits 806f34a/e9e2b04. Slim PRODUCT.md (29 lines) and ENGINEERING.md (39 lines) were already correct overviews.
**Files changed:**
- `/Users/neal/workspace/quickcam/PRODUCT_ZOOMED.md` — restored with verbose content from commit 806f34a
- `/Users/neal/workspace/quickcam/ENGINEERING_ZOOMED.md` — restored with verbose content from commit e9e2b04
**Patterns/decisions:** Same slim/zoomed pattern as T-002 (Dialocus) and T-005 (Peerwise). Zoomed files should contain the detailed rewrites, not the exhaustive originals or the slim versions.
**Gotchas:** None.
---

## T-005: Slim Docs — Peerwise
**Date:** 2026-03-29
**Built:** Split PRODUCT.md and ENGINEERING.md in the Peerwise project into slim overviews + detailed zoomed files. Created PRODUCT_ZOOMED.md and ENGINEERING_ZOOMED.md as verbatim copies of the originals, then rewrote PRODUCT.md (~35 lines) and ENGINEERING.md (~55 lines) as genuinely useful summaries covering all key concepts.
**Files changed:**
- `/Users/neal/workspace/peerwise/PRODUCT_ZOOMED.md` — created (verbatim copy of original PRODUCT.md)
- `/Users/neal/workspace/peerwise/ENGINEERING_ZOOMED.md` — created (verbatim copy of original ENGINEERING.md)
- `/Users/neal/workspace/peerwise/PRODUCT.md` — rewritten as slim overview
- `/Users/neal/workspace/peerwise/ENGINEERING.md` — rewritten as slim overview
**Patterns/decisions:** Same slim/zoomed pattern as T-002 for the Dialocus project. Slim versions include real content (not stubs), covering lifecycle, architecture, subsystems, data model, invariants, and what's built vs missing.
**Gotchas:** None. Peerwise has no TypeScript in its markdown files so tsc is unaffected.
---

## T-004: Slim Docs — Dialocus
**Date:** 2026-03-29
**Built:** Verified that PRODUCT.md and ENGINEERING.md were already split into slim overviews + detailed PRODUCT_ZOOMED.md and ENGINEERING_ZOOMED.md files during T-002. No changes needed — the slim/zoomed structure was already in place for the Dialocus project itself.
**Files changed:** None (already done in T-002)
**Patterns/decisions:** T-002 implemented the slim docs pattern for the Dialocus app, which is the same project T-004 targeted. This ticket was effectively a no-op.
**Gotchas:** None.
---

## T-003: Stream Tool Activity to Frontend
**Date:** 2026-03-29
**Built:** Backend now forwards `content_block_start` (tool_use) and `content_block_stop` events from Claude CLI as `tool-activity` SSE events. Frontend renders a muted status line showing what tool is running (e.g., "Read packages/api/src/routes/chat.ts"). Status shows inline in the "Thinking..." bubble when no text is streaming, or as a small line below the streaming content.
**Files changed:**
- `packages/api/src/routes/chat.ts` — added tool-activity SSE events in `handleStreamEvent`, added `formatToolInput` helper
- `packages/app/src/components/message-panel.tsx` — added `toolActivity` state, parses `tool-activity` SSE events
- `packages/app/src/components/message-feed.tsx` — accepts `toolActivity` prop, renders status in thinking bubble and below streaming content
**Patterns/decisions:** `content_block_stop` doesn't carry the tool name, so we just send `status: "done"` and the frontend clears the activity. Tool input formatting extracts the most relevant field per tool type.
**Gotchas:** The `content_block_start` event's `input` field may be empty or partially populated depending on Claude CLI version — `formatToolInput` handles missing input gracefully.
---

## T-002: Slim Context Docs — Stop Inlining, Start Pointing
**Date:** 2026-03-29
**Built:** Made CLAUDE.md a slim pointer file (~10 lines). PRODUCT.md and ENGINEERING.md are now slim overviews; full detail moved to PRODUCT_ZOOMED.md and ENGINEERING_ZOOMED.md. Sync writes the template directly (no placeholder replacement). The docs editor in project settings now has 4 tabs: Product, Product (detailed), Engineering, Engineering (detailed).
**Files changed:**
- `CLAUDE.md` — slim pointer file
- `PRODUCT.md` / `ENGINEERING.md` — slim overviews
- `PRODUCT_ZOOMED.md` / `ENGINEERING_ZOOMED.md` — full detail (new)
- `packages/api/src/routes/sync.ts` — removed placeholder replacement
- `packages/api/src/routes/projects.ts` — expanded docType enum to 4 values
- `packages/app/src/api.ts` — expanded docType union type
- `packages/app/src/components/project-settings.tsx` — 4 doc tabs with queries/state for zoomed docs
**Patterns/decisions:** DocType enum expanded inline in route handlers (not extracted to shared schema) since it's only used in two endpoints. Zoomed files save alongside slim files in one "Save Docs" action.
**Gotchas:** The `claudeMdTemplate` stored in the DB may still contain old placeholder syntax (e.g. `{{product.md}}`). It needs to be updated via the UI to the new pointer-only format — sync no longer does placeholder replacement.
---
