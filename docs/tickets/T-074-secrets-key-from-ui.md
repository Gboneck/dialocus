# T-074: Set the secrets encryption key from the UI

## Goal

Today the AES key that unlocks the encrypted secrets store comes only from the
`DIALOCUS_SECRETS_KEY` env var (`secrets-crypto.ts`). When it's unset the whole
Secrets feature is locked and the UI just tells you to "set the env var and
restart the server" — which means editing a file and bouncing the process.

Let the user set that key **from the UI**, persisted to a per-host file outside the
git tree, so a fresh machine can be unlocked without touching a shell — and so
setting it pulls existing local secrets into the encrypted DB immediately, no
restart.

## Decisions (already made — do not re-litigate)

- **Storage:** a single per-host file `~/.dialocus/secrets-key` (the key string,
  raw, no JSON), written with mode `0600`. **Not** a repo `.env`, not in the git
  tree at all — it lives next to the existing `~/.dialocus/projects/` per-host state.
- **Source precedence:** `process.env.DIALOCUS_SECRETS_KEY` **wins if set** (existing
  env-configured hosts are unchanged); otherwise the file is the source. The env
  path must keep behaving exactly as it does now.
- **Set is additive, not rotation:** the set endpoint **refuses** when a key is
  already active (env var set, or the file already exists) — returns a clear error.
  Key rotation would orphan all existing ciphertext and is explicitly out of scope.
  Changing the key stays a manual act (delete the file yourself).
- **Generate or paste:** the UI offers both — generate a strong key server-side
  (for first-time setup) or paste an existing key (to unlock a second machine with
  machine #1's key).
- **Reveal is allowed:** the active key can be revealed through the UI so it can be
  copied to another machine. Same risk class as the existing per-secret reveal
  endpoints. (Acknowledged tradeoff: the master key sits in cleartext on disk and is
  set/revealed through a no-auth endpoint — acceptable for this single-user,
  local, Tailscale-only app, matching the existing `.env` posture.)
- **Setting the key runs the migration immediately:** after a successful set, run
  the existing `migrateLocalSecretsToDb()` so legacy `~/.dialocus/projects/*.json`
  secrets land in the encrypted DB without a restart.

## Work

### Backend — key file as a second key source

**`packages/api/src/secrets-key-file.ts`** (new): the only module that touches
`~/.dialocus/secrets-key`.
- `keyFilePath()` → `join(homedir(), '.dialocus', 'secrets-key')`.
- `readKeyFile(): string | null` — sync read, returns trimmed contents or `null` if
  absent. Cache the result in-process; expose `invalidateKeyFileCache()` so the set
  endpoint refreshes it after writing (these are sync functions called per request
  via `locked()`, so don't re-stat the disk every call).
- `writeKeyFile({ key }): void` — `mkdir -p ~/.dialocus`, write the key with mode
  `0600`, then invalidate the cache.

**`packages/api/src/secrets-crypto.ts`** (edit): make the key source env-or-file.
- `passphrase()`: return `process.env.DIALOCUS_SECRETS_KEY` if set, else
  `readKeyFile()`, else throw `SecretsLockedError`.
- `isSecretsKeyConfigured()`: `true` if either source is present.
- Add `secretsKeySource(): 'env' | 'file' | null` for the status endpoint.
- Update the file's header comment — it currently says "Supplied per host like
  `MONGODB_URI`; there is no web unlock screen." That is no longer true; describe
  the env-or-file precedence and that the file is UI-settable.
- The per-passphrase derived-key cache already keys on the passphrase string, so a
  newly-set key derives correctly on the next call — no extra cache work needed,
  but confirm this in a comment.

**`packages/api/src/routes/secrets.ts`** (edit) — three new endpoints (host-level,
not project-scoped; colocated here because they're the same concept):
- `GET /api/secrets/key-status` → `{ configured: boolean, source: 'env' | 'file' | null }`.
  Never returns the key value. (The frontend currently infers locked-ness from a
  400 on the list call — this gives Global Settings a clean dedicated read.)
- `POST /api/secrets/key` — body `{ generate: true }` **or** `{ key: string }`.
  - `409 { error: '...' }` if a key is already active (env or file) — do not overwrite.
  - Validate a pasted key is non-empty and a sane length (reject < 16 chars with a
    clear message). For `generate`, mint `randomBytes(32).toString('base64')`.
  - `writeKeyFile`, then `await migrateLocalSecretsToDb()`, then return
    `{ source: 'file', key }` (return the key so the UI can show it for copying —
    essential for the generate path).
  - If `DIALOCUS_SECRETS_KEY` env is set, this is also a 409 (env wins; writing a
    file would be a no-op/confusing) with a message saying the key is managed by the
    environment on this host.
- `GET /api/secrets/key` (reveal) → `{ key: string, source }` reading the active
  source. Used to copy the key to another machine.

Add Zod schemas for the new request/response shapes in `@dialocus/shared` per the
existing pattern, and the API client methods in `packages/app/src/api.ts`.

### Frontend — Secrets Encryption section in Global Settings

Add a `SecretsEncryptionSection` to `packages/app/src/components/global-settings.tsx`
(follow the existing `section` + `h2 mt-10 mb-1` pattern used by the other sections;
no cards, whitespace-first, per FRONTEND.md). Server state via TanStack Query, draft
input via local state only where a base input needs it.

- Reads `key-status`. Three states:
  - **Configured via environment** (`source: 'env'`): show a calm "Managed by
    `DIALOCUS_SECRETS_KEY` on this host" status, Reveal available, no set control.
  - **Configured via file** (`source: 'file'`): "Secrets encryption is enabled on
    this machine," with **Reveal** (copies the key) available. No re-set control
    (rotation out of scope).
  - **Not configured** (`null`): the setup control — a **Generate a key** primary
    action and a paste field + **Use this key** secondary action. Exactly one primary
    button in view (FRONTEND.md).
- **On set success:** show the key once in a copyable block with the warning: "Save
  this key. The identical key is required on every machine that shares this database.
  If you lose it, the encrypted secrets cannot be recovered." Invalidate the
  `key-status` query and any per-project secrets queries so the lock clears live
  (FRONTEND.md feedback rule — no silent success).
- **Reveal:** an explicit button that fetches and displays the key in the same
  copyable block (don't show it until asked).
- Every action shows a disabled/loading state while in flight and surfaces errors
  inline (e.g. the 409 "already configured" / "managed by environment" messages).

**Update the per-project lock message** in
`packages/app/src/components/secrets-settings.tsx`: instead of "set
`DIALOCUS_SECRETS_KEY` and restart the server," it should say the encryption key
isn't set on this machine and point the user to **Global Settings → Secrets
Encryption** (link/route there if cheap, otherwise name the location clearly).

---

## Doc Changes

When done, make an intentional decision about each and fill in `## Changes`.

**PRODUCT.md** — Update the Secrets description: the encryption key can now be set
from the UI (Global Settings → Secrets Encryption), generated or pasted, saved to a
per-host file; env var still supported and takes precedence; setting it migrates
local secrets into the DB without a restart. Lose-the-key warning stands.

**PRODUCT_ZOOMED.md** — Record the contract: env-or-file precedence, set-refuses-when-
already-configured (no rotation), generate vs paste, reveal-to-copy, runtime
migration on set, and the cleartext-on-disk / no-auth-endpoint tradeoff.

**ENGINEERING.md** — Update the **Secrets Store** subsystem bullet: key source is now
`DIALOCUS_SECRETS_KEY` env **or** `~/.dialocus/secrets-key` (env wins), settable via
`GET /api/secrets/key-status`, `POST /api/secrets/key`, `GET /api/secrets/key`;
`secrets-key-file.ts` is the only module that touches the file; setting triggers
`migrateLocalSecretsToDb()`.

**ENGINEERING_ZOOMED.md** — Internals: the sync read-with-cache + `invalidateKeyFileCache`,
why the derived-key cache still works after a runtime set, the 409 guards (active key
/ env-managed), file mode `0600`, and the comment update in `secrets-crypto.ts`.

## QA Flows

<!-- For the QA runner agent, NOT for you to implement. -->

- On a machine with no key configured, Global Settings shows a "Secrets Encryption"
  section in the not-configured state with a Generate option and a paste field.
- Clicking Generate creates a key, shows it once with a save-it warning, and the
  status flips to enabled. Opening a project's Secrets tab no longer shows the locked
  message.
- After a key is set, the section shows it as enabled with a Reveal action; clicking
  Reveal displays the key for copying.
- Attempting to set a key when one is already configured is rejected with a clear
  message (no silent overwrite).
- A project that previously showed "Secrets locked" now points the user to Global
  Settings → Secrets Encryption.

## Changes

**Backend**
- **`packages/api/src/secrets-key-file.ts`** (new) — the only module touching `~/.dialocus/secrets-key`. `keyFilePath()`, `readKeyFile()` (sync, in-process cached including the absent-file `null` case), `invalidateKeyFileCache()`, `writeKeyFile({ key })` (`mkdir -p`, mode `0600`, then invalidate).
- **`packages/api/src/secrets-crypto.ts`** — `passphrase()` is now env-or-file (env wins); added `secretsKeySource(): 'env' | 'file' | null`; `isSecretsKeyConfigured()` derives from it. Updated the header comment (no longer "no web unlock screen") and added the note that the per-passphrase derived-key cache works unchanged after a runtime set. `SecretsLockedError` message is now source-agnostic.
- **`packages/api/src/routes/secrets.ts`** — three host-level endpoints (not behind `locked()`): `GET /api/secrets/key-status` → `{ configured, source }`; `POST /api/secrets/key` (generate `randomBytes(32).base64` or paste; `409` when env-managed or a file key already exists; `400` for `< 16` chars; on success `writeKeyFile` + `await migrateLocalSecretsToDb()` + return `{ source: 'file', key }`); `GET /api/secrets/key` reveal. The `locked()` 400 message is updated to match.
- **`packages/shared/src/schemas/secrets-key.ts`** (new, exported from `index.ts`) — `SecretsKeyStatus`, `SetSecretsKeyInput`, `SecretsKeyValue`, `SecretsKeySource` Zod schemas/types.
- **`packages/api/src/routes/secrets-key.test.ts`** (new) — 8 tests over the key file (round-trip, `0600`), `secretsKeySource` precedence, and all three endpoints (status, generate, paste, 409 guards, too-short, reveal). Real Fastify + Mongo, isolated `$HOME` per test.

**Frontend**
- **`packages/app/src/api.ts`** — new `secretsKeyApi` (`status`/`reveal`/`set`) using the shared types.
- **`packages/app/src/components/global-settings.tsx`** — new `SecretsEncryptionSection` with three states (env-managed / file-enabled / not-configured-setup), generate + paste controls, reveal, copyable key block with the save-it warning, and invalidation of `secrets-key-status` + per-project `secrets` queries so the lock clears live.
- **`packages/app/src/components/secrets-settings.tsx`** — the per-project locked panel now points to **Global Settings → Secrets Encryption** via a router `Link` instead of "set the env var and restart."

**Docs** — PRODUCT.md (Secrets paragraph), PRODUCT_ZOOMED.md (Secrets Store contract + the responsive bullet), ENGINEERING.md (Secrets Store subsystem bullet), ENGINEERING_ZOOMED.md (env-var doc, Encryption + new Key file paragraph, Locked feature) all updated for the env-or-file key source.

**Decisions / notes**
- Set-key validation lives in the route (not the Zod schema) so error messages are clean — the schema is a loose `{ generate?, key? }` shape and the route enforces exactly-one-path + the `≥ 16` floor.
- No frontend test (the app package still has zero frontend test infra — same constraint noted in T-073). Backend is fully covered; the section's UI flow is in ## QA Flows for the QA agent.
