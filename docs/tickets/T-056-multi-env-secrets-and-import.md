# T-056: Multi-environment secrets + import from .env

## Goal

Make the per-project secrets store (T-053) more sophisticated in two ways the flat single-value model can't support:

1. **Pull `.env` values back into the UI.** Today values only flow outward (UI → store → `.env`/GitHub). Add an **Import from .env** that reads the project's `.env`, previews the diff, and merges it into the store. The current model is a dead-end: a value typed into a `.env` by hand (or by an agent) can never get back into the source of truth.

2. **Multiple value sets per project (environments).** A project has a `local` and a `prod` set by default (and can add more, e.g. `staging`). Most keys are the **same everywhere** (`ANTHROPIC_API_KEY`); some **differ per environment** (`MONGO_URI`: localhost vs Atlas). You must be able to write *either* environment's `.env` without losing the other's stored values.

This builds directly on T-053 (`packages/api/src/secrets-store.ts`, `packages/api/src/routes/secrets.ts`, `packages/app/src/components/secrets-settings.tsx`, `secretsApi` in `api.ts`). It is a model change to the secrets store plus the API and UI that ride on it. Push-to-GitHub and Reconcile (which serve the deploy) stay pinned to **prod**.

## Background — current model (T-053)

The store is a flat `{ env: Record<string,string>, meta }` local file at `~/.dialocus/projects/<projectId>.json`. `GET /secrets` returns key names only; `GET /secrets/:key` reveals one value; `PUT /secrets` patches `{ set, remove }`; `write-env`/`push-github`/`reconcile` operate on the single map. The editor is a masked key/value list. All of that is replaced/extended below — read those files first.

## Model

New store shape (replaces the flat `env` map):

```jsonc
{
  "environments": ["local", "prod"],        // ordered; local + prod always present
  "shared": { "ANTHROPIC_API_KEY": "..." }, // keys with ONE value across all environments
  "byEnvironment": {                         // keys whose value DIFFERS per environment
    "local": { "MONGO_URI": "mongodb://localhost/app" },
    "prod":  { "MONGO_URI": "mongodb+srv://atlas/app" }
  },
  "meta": { "lastPushedAt": "...", "lastReconciledAt": "..." }
}
```

**Invariant:** a key is in `shared` *or* in `byEnvironment` (under one or more environments) — never both. The "varies per environment" toggle moves a key between the two layers.

**Resolve(env) = `{ ...shared, ...(byEnvironment[env] ?? {}) }`** — this is the materialized set for an environment, used by write-env, push-github, reconcile.

### Migration (must not break existing stores)
`readSecretsStore` must accept a legacy `{ env, meta }` file and normalize it in memory to `{ environments: ['local','prod'], shared: <legacy env>, byEnvironment: { local: {}, prod: {} }, meta }`. Legacy flat values become `shared` (they had one value — correct). The normalized shape is what gets persisted on the next write. Keep `SecretsStoreSchema` as the validator for the new shape; do the legacy detection/normalization before/around the parse. A corrupt (non-legacy, non-valid) file still throws (don't silently drop secrets).

Name the per-environment layer `byEnvironment` (env name → key/value map). Per CLAUDE.md naming: `store.byEnvironment['prod']['MONGO_URI']` should read as exactly what it is.

## Work — API (`packages/api/src/routes/secrets.ts`)

All routes keep the existing conventions: `getProjectDir`, `runGh` (value via stdin, stderr surfaced verbatim), Zod-parsed bodies, structured `{ error }` on failure. **Never** return values from the list endpoint or log them. Register specific subpaths before `/:key` (Fastify handles static-vs-param, but keep it readable).

1. **`GET /api/projects/:id/secrets`** — structure only, no values:
   ```ts
   {
     environments: string[],
     keys: { name: string, scope: 'shared' | 'perEnv', setIn?: string[] }[], // setIn = envs with a non-empty value (perEnv only)
     meta,
     required: string[],
     optional: string[],
     missingRequired: string[], // required names absent from resolve('prod') — required is a DEPLOY (prod) concept
   }
   ```

2. **`GET /api/projects/:id/secrets/:key?env=<env>`** — reveal one value. If the key is `shared`, return the shared value (ignore `env`). If `perEnv`, return `byEnvironment[env]?.[key] ?? ''`. `env` defaults to `'local'`. 404 if the key exists in neither layer.

3. **`PUT /api/projects/:id/secrets`** — patch values within their current scope (does NOT change scope — see `/scope`):
   ```ts
   {
     shared?:        { set?: Record<string,string>, remove?: string[] },
     byEnvironment?: Record<string /*env*/, { set?: Record<string,string>, remove?: string[] }>,
   }
   ```
   Apply removes after sets. Reject (400) a `set` that would put the same key in both layers (defends the invariant). Return the resulting `keys` structure (names + scope), no values.

4. **`POST /api/projects/:id/secrets/scope`** — move a key between layers, value-preserving, **server-side** (so the client never has to reveal a value just to fork it):
   ```ts
   { key: string, scope: 'shared' | 'perEnv', fromEnv?: string }
   ```
   - → `perEnv`: copy `shared[key]` into `byEnvironment[env][key]` for **every** environment, then delete `shared[key]`. 400 if the key isn't currently shared.
   - → `shared`: set `shared[key] = byEnvironment[fromEnv][key]` (the value the user is looking at — `fromEnv` is the active environment, required), delete `key` from every environment's map. 400 if the key isn't currently perEnv. This **discards** the other environments' values for that key — that's intended (the UI warns).

5. **`POST /api/projects/:id/secrets/environments`** — manage the environment list:
   ```ts
   { add?: string[], remove?: string[] }
   ```
   Env names validated against `^[a-z][a-z0-9-]*$`. `local` and `prod` are permanent — 400 on attempting to remove them. Removing an env deletes its `byEnvironment[env]` map (its per-env values are dropped; shared keys are unaffected). Adding an env creates an empty map.

6. **`POST /api/projects/:id/secrets/write-env`** — `{ env: string }` (default `'local'`). Write `<projectDir>/.env` from `resolve(env)` (`KEY=value\n`), ensure `.env` is gitignored (existing `ensureGitignored`). Return `{ env, wrote: string[] }`. Writing `local` then `prod` must each materialize that env's resolved set — the store keeps both layers intact (this is the "write either without losing the other" guarantee; the `.env` file holds one env at a time, the *store* holds all).

7. **`POST /api/projects/:id/secrets/import-env`** — read `<projectDir>/.env` back into the store:
   ```ts
   { env: string, apply?: boolean }
   ```
   - 400 if no `.env` exists. Parse `KEY=value` lines; ignore blank lines and `#` comments; split on the first `=`.
   - Diff each parsed key against the store + `resolve(env)`:
     - `new`: key in neither layer → will be added as **perEnv under `env`**.
     - `changed`: key exists but `resolve(env)[key] !== importedValue` → will update. Include `scope` and, for shared keys, `affectsAllEnvironments: true`.
     - `unchanged`: equal.
   - `apply` falsy → return `{ new, changed, unchanged }` (preview, **no writes**). Each entry is `{ key, scope?, affectsAllEnvironments? }` — never echo values for keys that aren't `new` (a `changed` shared value would otherwise leak a tracked secret; show key + "will change" only). For `new` keys it's fine to confirm the key name only.
   - `apply` true → write per the **import target rule**:
     - existing **shared** key → update `shared[key]` (changes all environments — that's why the preview flags it).
     - existing **perEnv** key → set `byEnvironment[env][key]`.
     - **new** key → set `byEnvironment[env][key]` (per-env under the selected env — a `.env` is one environment's materialized truth, so its novel keys belong to that environment; the user can later toggle one to shared).
   - Return what changed (keys + scope), no values.

8. **`POST /api/projects/:id/secrets/push-github`** — unchanged externally except it now pushes `resolve('prod')` (optionally a `keys` subset). Update `meta.lastPushedAt`.

9. **`GET /api/projects/:id/secrets/reconcile`** — diff GitHub secret **names** against `resolve('prod')` keys and the manifest. Buckets unchanged: `inGitHubNotTracked`, `trackedNotPushed`, `missingRequired` (required not in `resolve('prod')`). Update `meta.lastReconciledAt`.

`gh` is assumed installed + authenticated (same prerequisite as T-053). Any gh/git/file failure returns a structured `{ error }` with the underlying message — never swallowed.

## Work — store (`packages/api/src/secrets-store.ts`)

- Update `SecretsStoreSchema` to the new shape (`environments`, `shared`, `byEnvironment`, `meta`).
- `readSecretsStore` normalizes legacy `{ env }` files (see Migration). Missing file → a fresh `{ environments: ['local','prod'], shared: {}, byEnvironment: { local: {}, prod: {} }, meta: {} }`.
- Add small, well-named helpers used by the routes so the route handlers stay thin and the layer invariant lives in one place — e.g. `resolveEnvironment({ store, env })`. Keep this module the *only* thing that touches the secrets path; values never go to Mongo, never logged.

## Work — frontend (`secrets-settings.tsx`, `api.ts`)

Extend `secretsApi` to match the routes above (`list` returns the new structured shape; `reveal(id, key, env)`; `save` takes the new patch; add `setScope`, `manageEnvironments`, `writeEnv(id, env)`, `importEnv(id, env, apply)`; `pushGithub`/`reconcile` unchanged). Keep `pushGithub` with no env param (server uses prod).

Editor changes (match the existing dark Tailwind styling already in this file — don't introduce a component library T-053 didn't; the environment selector can be a simple segmented control of buttons):

- **Active-environment selector** at the top — the environments from the store, one active at a time. The active environment governs: which value the editor shows for per-env rows, the **Write .env** target, and the **Import** target. Include a small **+ add environment** (name input, validated) and a remove (×) on non-default envs (`local`/`prod` not removable). Adding/removing calls `manageEnvironments` with feedback.
- **Rows.** Each row: `KEY` + masked value (with reveal) + a **"varies per environment"** toggle + remove. Reveal fetches the value for `(key, activeEnv)`.
  - Shared row: one value, identical across environments. The value edits `shared[key]`.
  - Per-env row: shows a small `per-env` badge; the value field edits the **active environment's** value. Switching the active environment re-loads per-env rows' values (mask until revealed again).
  - Toggling **on** calls `POST /scope { scope: 'perEnv' }` (server seeds all envs from the shared value). Toggling **off** calls `POST /scope { scope: 'shared', fromEnv: activeEnv }` and **must warn** that other environments' values for this key will be discarded (collapse to the active env's value). Both invalidate the secrets query.
- **Buttons** (each with FRONTEND.md feedback — disabled/loading + success/error):
  - **Save** (`PUT`) — sends shared + per-env patches built from touched rows.
  - **Write .env** — labeled with the active env, e.g. `Write .env (local)`.
  - **Import from .env** — calls `importEnv(env, apply:false)`, renders the preview (new / changed / unchanged; shared-key changes flagged "affects all environments"), with a **Confirm import** that calls `apply:true` and invalidates. This is the values-back-into-the-UI flow.
  - **Push to GitHub (prod)** and **Reconcile (prod)** — labeled to make the prod target explicit; behavior as today.
- Keep the existing required-but-missing chips (now driven by `resolve('prod')` missingRequired) and the three reconcile drift buckets.

Server state via TanStack Query (`['secrets', projectId]`); unsaved edits in local/draft state only (per FRONTEND.md state rules — drafts may be local, server data must be query-managed). Verify in-browser at mobile + desktop widths per STANDARDS "Visual Review".

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — "What's Built": note per-environment secrets (local/prod + custom) and import-from-.env.

**PRODUCT_ZOOMED.md** — update the Secrets Store section: the environments model (shared vs per-env), the "write either env without losing the other" guarantee, the import preview/merge flow + import target rule, and that push/reconcile are prod-pinned.

**ENGINEERING.md** — Secrets Store subsystem bullet: mention the environment-aware model and import.

**ENGINEERING_ZOOMED.md** — the new store shape, the legacy `{ env }` migration, `resolve(env)`, the full endpoint set (incl. `/scope`, `/environments`, `/import-env`), the layer invariant, and the import target rule. These are the sharp edges a future agent must not get wrong.

Update these when your ticket changes how something works. If nothing needed updating, say why.

## QA Flows

<!-- Verified by a separate gstack QA agent. Do not write test infrastructure from this. -->

- User opens a project's Secrets tab, adds a shared secret, Saves, reopens the tab — the key is present (value masked).
- User toggles a key to "varies per environment", sets different values for `local` and `prod`, Saves; switching the active environment shows the correct value for each.
- User clicks Write .env while `local` is active — `.env` has local's values; switches to `prod`, Write .env — `.env` now has prod's values; switching back and revealing shows local's values are still stored (nothing lost).
- User clicks Import from .env, sees a preview (new / changed / unchanged), confirms, and the imported values appear in the editor for the selected environment.
- User adds a `staging` environment; it appears in the selector and can hold its own per-env values; user removes it and it's gone (`local`/`prod` can't be removed).
- Push to GitHub and Reconcile operate on prod's resolved values; the "in GitHub but not tracked" bucket still surfaces forgotten secrets.

## Changes

**Store (`packages/api/src/secrets-store.ts`).** Replaced the flat `{ env, meta }` schema with the environment-aware `{ environments, shared, byEnvironment, meta }` shape. `readSecretsStore` now normalizes legacy flat files (detected by `'env' in parsed && !('environments' in parsed)`) into the new shape in memory (legacy keys → `shared`), reads a missing file as a fresh `local`/`prod` store, and still throws on a corrupt non-legacy file. Added three exported helpers that hold the model in one place: `resolveEnvironment({ store, env })` (the materialized set = shared overlaid with the env's per-env values), `keyScope({ store, key })` (`'shared' | 'perEnv' | null`), and `describeStoreKeys({ store })` (the structure-only `{ name, scope, setIn? }[]` view used by responses).

**API routes (`packages/api/src/routes/secrets.ts`).** Reworked every endpoint onto the new model and added three: `GET /secrets` now returns `{ environments, keys: [{name,scope,setIn?}], meta, required, optional, missingRequired }` (missingRequired vs `resolve('prod')`); `GET /secrets/:key?env=` reveals one value (shared ignores env, perEnv reads the env); `PUT /secrets` takes scoped `{ shared, byEnvironment }` patches and 400s on a both-layers conflict; new `POST /secrets/scope` moves a key between layers server-side; new `POST /secrets/environments` adds/removes envs (`local`/`prod` permanent, name regex `^[a-z][a-z0-9-]*$`); `POST /secrets/write-env` writes `resolve(env)`; new `POST /secrets/import-env` reads `.env` back (preview diff with no values for tracked keys, then apply per the import target rule); `push-github` and `reconcile` now resolve the prod environment (`DEPLOY_ENV`). Added a `parseDotEnv` helper (skip blank/`#`, split on first `=`).

**Frontend API (`packages/app/src/api.ts`).** New `SecretKeyInfo`, `SecretsList` (now `{ environments, keys, ... }`), `SecretsPatch`, and `SecretsImportPreview` types. `secretsApi`: `reveal(id,key,env)`, `save` takes the scoped patch, new `setScope`, `manageEnvironments`, `writeEnv(id,env)`, `importEnv(id,env,apply)`; `pushGithub`/`reconcile` unchanged (server pins prod).

**Frontend UI (`packages/app/src/components/secrets-settings.tsx`).** Added an active-environment segmented selector with inline add (validated) / remove (× on non-default envs). Rows now carry a `scope` and a per-env badge + a Shared/Per-env toggle (tracked keys go through `/scope`; collapsing to shared `window.confirm`s the discard; new unsaved rows flip locally and land on Save). Switching environments re-masks per-env rows. Save builds shared + active-env patches from touched rows and removes per-env keys across all envs. Buttons relabeled with their target (`Write .env (<env>)`, `Import from .env (<env>)`, `Push to GitHub (prod)`, `Reconcile (prod)`), each with loading/success/error feedback. New import-preview panel (new/changed/unchanged buckets, shared changes flagged "affects all environments", Confirm import) via the `ImportBucket` sub-component. Required-but-missing chips now labeled prod.

**Docs.** PRODUCT.md (What's Built sentence), PRODUCT_ZOOMED.md (Secrets Store: environments model, write-either guarantee, import flow + target rule, prod-pinning), ENGINEERING.md (Secrets Store bullet), ENGINEERING_ZOOMED.md (new store shape, legacy migration, `resolve(env)`, full endpoint set incl. `/scope` `/environments` `/import-env`, layer invariant, import target rule).

`tsc --noEmit` passes clean across shared/api/app.
