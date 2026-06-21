# T-086: Resolve Dialocus's own server-side secrets from its project secrets store

## Goal

Dialocus's own server-side AI calls (today: OpenAI transcription in the chat
composer) should read their API key from the **Dialocus project's encrypted
secrets store in the DB** — the same store the UI manages — instead of relying
on a hand-maintained `packages/api/.env`.

Right now `routes/transcribe.ts` reads `process.env.OPENAI_API_KEY`, which is
only populated if someone manually fills in `packages/api/.env` before the API
process starts. That's the opposite of the model the rest of the app uses:
every *other* project Dialocus launches gets its secrets injected from the DB
(`resolveLaunchEnv` in `routes/server.ts`). Dialocus should dogfood that same
store **for itself** — look up the project whose slug is `dialocus` and read its
resolved secrets — so that setting `OPENAI_API_KEY` in the Secrets tab "just
works" with no `.env` editing and no restart.

This is primarily dev ergonomics: in production the deployed instance leans on
the `process.env` fallback (its key comes from the deploy's injected env), so
the fallback must remain intact.

## Work

### 1. New helper: `resolveSelfSecret`

Create `packages/api/src/self-secrets.ts` exporting a single function:

```ts
resolveSelfSecret({ key }: { key: string }): Promise<string | undefined>
```

Semantics — **project store wins, `process.env` is the fallback** (mirrors the
"project secrets spread last" precedence in `resolveLaunchEnv`):

1. Find the self-project: `getDb().collection('projects').findOne({ slug: SELF_SLUG })`.
2. If found, `readSecretsStore({ projectId })` → `resolveEnvironment({ store, env: SELF_ENV })`,
   and if `resolved[key]` is present **and non-empty**, return it.
3. Otherwise return `process.env[key]` (which may itself be `undefined`).

Constants at the top of the file, each with a one-line comment:
- `const SELF_SLUG = process.env.DIALOCUS_SELF_SLUG ?? 'dialocus'` — which project
  row represents this running app. Env-overridable so a rename or a differently-named
  local project doesn't silently break self-resolution.
- `const SELF_ENV = 'local'` — resolve the `local` layer, exactly like `resolveLaunchEnv`'s `LAUNCH_ENV`.

Fallback / failure behavior (graceful — a self-secret miss must never 500 the caller):
- **Project not found** (`findOne` → `null`) → fall back to `process.env[key]`.
- **Secrets locked** (`readSecretsStore` throws `SecretsLockedError`) → fall back to
  `process.env[key]`. Mirror the `catch (err instanceof SecretsLockedError)` shape in
  `resolveLaunchEnv` (`routes/server.ts:69-74`).
- **Key absent or empty string** in the resolved store → fall back to `process.env[key]`.
- Log a single greppable `INFO:` line indicating the source actually used
  (`self-secret <KEY> resolved from project store` vs `... from process.env`).
  **Never log the secret value** — names/sources only (same discipline as `resolveLaunchEnv`).

Testability — follow the injectable-dependency pattern already used by
`resolveLaunchEnv` (`readStore = readSecretsStore` default) and `gh = runGh` in
`routes/secrets.ts`. Inject the two collaborators so the function is unit-testable
on a host that has a real secrets key:
```ts
resolveSelfSecret({
  key,
  readStore = readSecretsStore,
  findSelfProject = defaultFindSelfProject, // wraps the getDb().collection('projects').findOne({ slug })
}: { key: string; readStore?: ...; findSelfProject?: () => Promise<{ id: string } | null> })
```

Do **not** build a `resolveSelfEnv` / multi-key variant — transcription needs one
key and there is no second caller yet (STANDARDS: every function needs a caller).

### 2. Wire `routes/transcribe.ts`

Replace:
```ts
const key = process.env.OPENAI_API_KEY
```
with:
```ts
const key = await resolveSelfSecret({ key: 'OPENAI_API_KEY' })
```
Keep everything else identical, including the existing `if (!key) → 400` guard and
its message. Resolution stays **at request time**, so the feature still
locks/unlocks without a restart — now driven by the Secrets tab rather than `.env`.
(Acceptable cost: one DB read + decrypt per transcription request; transcription is
low-frequency and this matches the existing "read the key per request" intent.)

### 3. Out of scope (do not implement)

- The `claude` coding-agent runner (`claude-runner.ts`) keeps sourcing
  `ANTHROPIC_API_KEY` from `process.env`. Not part of this ticket. If we later want
  the runner to source its key from the self-project too, that's a follow-up that
  reuses `resolveSelfSecret`.
- No new HTTP endpoints, no UI changes.

## Tests

Unit tests for `self-secrets.ts` (inject `readStore` + `findSelfProject`; STANDARDS:
tests are the spec). Cover:
- Returns the store value when the self-project exists and the key is present.
- **Store value wins over `process.env`** when both are set (precedence).
- Falls back to `process.env` when the self-project is not found.
- Falls back to `process.env` when `readStore` throws `SecretsLockedError`.
- Falls back to `process.env` when the key is absent/empty in the resolved store.
- Returns `undefined` when neither source has the key.

Update `routes/transcribe.test.ts` so the existing "no key → 400" case still passes
through the new path (the unset case = self-project absent + `process.env` unset →
`resolveSelfSecret` returns `undefined` → 400). Don't weaken the existing coverage.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — Likely no change; this is an internal secrets-resolution detail, not a product-visible workflow. Confirm and state so.

**PRODUCT_ZOOMED.md** — Likely no change. Confirm.

**ENGINEERING.md** — Add a one-line note in the secrets/architecture overview that Dialocus resolves *its own* server-side secrets from the `dialocus` project's store (self-dogfooding), with `process.env` as fallback.

**ENGINEERING_ZOOMED.md** — Required. Update the transcription section (~lines 306-312) so it no longer says the key is read straight from `process.env`; document `resolveSelfSecret` (slug lookup → `resolveEnvironment('local')` → `process.env` fallback), the `DIALOCUS_SELF_SLUG` override, and the locked/not-found fallback behavior. Cross-reference `resolveLaunchEnv` as the sibling pattern (child projects) vs `resolveSelfSecret` (the app itself).

Also check for a `CLAUDE.md` in `packages/api/src/` and add `self-secrets.ts` to it if one exists.

The test: would someone reading the docs now have an accurate mental model of where Dialocus's own OpenAI key comes from? If not, fix it.

## QA Flows

- With `OPENAI_API_KEY` set in the Dialocus project's Secrets tab (and **no** value in `packages/api/.env`), the voice-input mic in the chat composer transcribes audio successfully — i.e. the "Transcription not configured" error does not appear.
- With the key removed from both the Secrets store and `process.env`, voice input surfaces the "Transcription not configured" message (the fallback-to-400 path still works).

## Changes

**Created `packages/api/src/self-secrets.ts`** — `resolveSelfSecret({ key, readStore?, findSelfProject? })`. Finds the project whose `slug` is `SELF_SLUG` (`process.env.DIALOCUS_SELF_SLUG ?? 'dialocus'`), reads its store, `resolveEnvironment({ env: 'local' })`s it, and returns the resolved value **if present and non-empty**; otherwise `process.env[key]`. Project-not-found, `SecretsLockedError`, and absent/empty value all fall back to env (a self-secret miss must never 500). Non-locked store errors propagate. One value-redacted `INFO:` line names the source used. Both collaborators are injected (defaults: `readSecretsStore`; `defaultFindSelfProject` wrapping `getDb().collection('projects').findOne({ slug })`), mirroring `resolveLaunchEnv`'s `readStore` and `routes/secrets.ts`'s `gh = runGh`.

**Wired `packages/api/src/routes/transcribe.ts`** — replaced `const key = process.env.OPENAI_API_KEY` with `const key = await resolveSelfSecret({ key: 'OPENAI_API_KEY' })`. Everything else (the `if (!key) → 400` guard + message, request-time resolution) is unchanged.

**Tests** — new `packages/api/src/self-secrets.test.ts` (7 cases: store hit, store-wins-over-env precedence, project-not-found fallback, `SecretsLockedError` fallback, absent/empty fallback, neither-source → `undefined`, plus non-locked error propagates). Updated `packages/api/src/routes/transcribe.test.ts` to `connectDb()`/`closeDb()` against a throwaway `dialocus_test_transcribe` DB (no `dialocus`-slug project there → `findSelfProject` returns null → resolution falls through to `process.env`, preserving all four original assertions including no-key → 400). Full api suite: 107/107 pass; `pnpm -r typecheck` clean.

**Out of scope (unchanged):** `claude-runner.ts` still sources `ANTHROPIC_API_KEY` from `process.env`; no new endpoints or UI.

**Docs:**
- **PRODUCT.md** — no change. Internal secrets-resolution detail, not a product-visible workflow.
- **PRODUCT_ZOOMED.md** — no change. Same reason.
- **ENGINEERING.md** — added a self-dogfooding note to the **Secrets Store** bullet and updated the **Voice Input / Transcription** bullet (key now via `resolveSelfSecret`, store-wins/env-fallback).
- **ENGINEERING_ZOOMED.md** — rewrote the transcription key-resolution paragraph (slug lookup → `resolveEnvironment('local')` → `process.env` fallback, `DIALOCUS_SELF_SLUG` override, locked/not-found graceful fallback) and cross-referenced `resolveLaunchEnv` as the child-project sibling; noted the per-request DB key lookup in the "stateless" line.
- **`packages/api/src/CLAUDE.md`** — none exists, so nothing added.
