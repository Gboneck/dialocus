# T-072: Move secrets into the shared DB, encrypted at rest

## Goal

Make project secrets **portable across machines** by moving them from per-machine local files into the shared MongoDB, **encrypted at rest** with a key supplied per host. Today secrets live only in `~/.dialocus/projects/<projectId>.json` on one machine; a second device pointed at the same Atlas has none of them, which is exactly the "land somewhere new and lose a day" failure we're eliminating.

This is the third multi-device ticket. It is **independent of T-070/T-071** (can land in any order). It deliberately changes the security posture (secrets were previously *never* in Mongo) — mitigated by encrypting them so a DB compromise alone doesn't expose plaintext.

## Background (current state — verified)

- `packages/api/src/secrets-store.ts` (the **only** module that touches the secrets file) persists to `~/.dialocus/projects/<projectId>.json`. Shape: `{ environments: string[], shared: Record<string,string>, byEnvironment: Record<string, Record<string,string>>, meta: {...} }` (it also normalizes a legacy flat `{ env }` shape on read).
- Public interface: `readSecretsStore({ projectId })`, `writeSecretsStore({ projectId, store })`, `resolveEnvironment({ store, env })`, `keyScope({ store, key })`, `describeStoreKeys({ store })`.
- Callers that must keep working unchanged: `routes/secrets.ts` (all secrets endpoints — 8 read sites, 5 write sites), and bootstrap (`bootstrap/effects.ts` re-exports read/write; `bootstrap/steps.ts` writes `GCP_SA_KEY`/`MONGO_URI`/manual secrets during a run).
- **No encryption exists** in the codebase — only `randomBytes` for password/id generation. No KMS, no key env var.

## Work

### 1. Encryption key from a per-host env var

Create `packages/api/src/secrets-crypto.ts`:

- Read the key material from **`process.env.DIALOCUS_SECRETS_KEY`** (a passphrase). This is the **same secret on every machine** — it must be, because it decrypts ciphertext that lives in the shared DB. (The earlier "passphrase per machine" framing means *you enter the same passphrase on each machine*, not a different one per host.)
- Derive a 32-byte key via **`scrypt`** from the passphrase + a fixed app salt (store the salt as a constant; it's not secret — its job is domain separation, and a per-value random IV provides the real protection). Use `node:crypto` only; no new dependencies.
- `encryptValue(plaintext: string): string` → AES-256-GCM with a **random IV per call**; return a self-describing string packing `iv:authTag:ciphertext` (base64 segments) so it round-trips without external metadata.
- `decryptValue(packed: string): string` → inverse; throws on auth-tag mismatch (tampering / wrong key).
- `isSecretsKeyConfigured(): boolean` and a single `assertSecretsAvailable()` used by callers to fail cleanly.

**Missing/invalid key behavior:** if `DIALOCUS_SECRETS_KEY` is unset, the secrets *feature* disables itself — reads/writes return a clear, structured error (`{ error: 'Secrets locked: DIALOCUS_SECRETS_KEY not set' }`, HTTP 400) and the rest of the app keeps running. A wrong key surfaces as a decrypt error on read (do not crash the process). Never log key material or plaintext secret values.

### 2. DB-backed, encrypted secrets store (rewrite `secrets-store.ts` internals, keep the interface)

- New Mongo collection **`project_secrets`**, one document per project: `{ projectId, environments, shared, byEnvironment, meta }` — same logical shape as today, but **every secret value string is stored as the `encryptValue(...)` ciphertext**. Key *names* and the `environments`/scope structure stay **plaintext** (the UI already lists names without values; names aren't the sensitive part). `meta` (timestamps) stays plaintext.
- Keep the **exact public signatures** of `readSecretsStore`, `writeSecretsStore`, `resolveEnvironment`, `keyScope`, `describeStoreKeys` so no caller changes. Internally:
  - `readSecretsStore` loads the doc and **decrypts values** into the in-memory `SecretsStore` the rest of the code already expects (so `resolveEnvironment`/`describeStoreKeys` work on plaintext in memory, unchanged).
  - `writeSecretsStore` **encrypts values** before persisting to Mongo.
  - `resolveEnvironment`, `keyScope`, `describeStoreKeys` operate on the in-memory (decrypted) store — unchanged logic.
- `readSecretsStore` for a project with no document returns the same "fresh empty store" it does today.
- This keeps blast radius to one module; `routes/secrets.ts` and bootstrap are untouched except that read/write now require the key (see §4 error handling).

### 3. One-time migration from local files → encrypted DB

Add a startup migration (greppable logging, idempotent):

- For each `~/.dialocus/projects/*.json` present on this host with **no** corresponding `project_secrets` doc in Mongo: read it (normalizing the legacy flat shape via the existing logic), encrypt the values, and write the `project_secrets` doc.
- **Do not delete the local file** — leave it as a backup. Log `INFO: migrated secrets for project <id> to encrypted DB (local file retained as backup)`.
- If `DIALOCUS_SECRETS_KEY` is unset, **skip migration** with a clear `WARN` (can't encrypt without the key) — don't fail startup.
- If a `project_secrets` doc already exists, skip (idempotent; never overwrite DB from a stale local file).

### 4. Route + bootstrap error surfaces

- `routes/secrets.ts`: where it calls read/write, a missing-key error must become a clean `400 { error: 'Secrets locked: set DIALOCUS_SECRETS_KEY' }` rather than a 500/stacktrace. (Centralize via `assertSecretsAvailable()` at the top of the handlers, or map the thrown error.)
- Bootstrap: `provisionGcp`/`provisionMongo`/`collectManualSecrets` write secrets through the store. If the key is unset during a bootstrap run, those steps should **fail with a clear, actionable error** (`Secrets locked: DIALOCUS_SECRETS_KEY not set`) like any other step failure — the run halts and is resumable once the env var is set, consistent with the existing step-failure model. Do not silently skip.

### 5. Frontend

Minimal. The Secrets tab already shows names + scope and reveals values on demand — that flow is unchanged because the module interface is preserved. The only addition: when the API returns the "Secrets locked" error, the Secrets tab shows a clear inline message ("Secrets are locked on this machine — set `DIALOCUS_SECRETS_KEY` and restart the server") instead of a generic failure. Follow FRONTEND.md feedback rules.

### Non-goals

- No web-UI passphrase prompt / unlock screen — the key comes from the env var (matches how `MONGODB_URI` etc. are already supplied per host).
- No key rotation tooling in this ticket (note as a follow-up: rotating `DIALOCUS_SECRETS_KEY` would require a re-encrypt pass).
- No change to `gh secret set` push, `.env` write/import, or reconcile behavior beyond their values now coming from the encrypted store.
- No deletion of the legacy local files (kept as backup).

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

Expected updates: this **changes a documented invariant** — PRODUCT.md and ENGINEERING.md currently state secrets are *never* in Mongo. Update both: secrets now live in the `project_secrets` collection **encrypted at rest** (AES-256-GCM, key from `DIALOCUS_SECRETS_KEY` via scrypt), portable across machines; names/scope are plaintext, values are ciphertext; the local `~/.dialocus/projects/*.json` is now a one-time migration source + backup, not the source of truth. ENGINEERING_ZOOMED.md — the crypto format (`iv:authTag:ciphertext`), the locked-feature degradation, and the bootstrap step-failure-when-locked behavior. Update the secrets-store CLAUDE.md if present. If a file needs no change, say why.

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement.
     Do not write test files, test utilities, or test infrastructure based on this section.
     These flows will be verified by a separate gstack QA agent after your implementation is complete. -->

- With `DIALOCUS_SECRETS_KEY` set, the Secrets tab works end-to-end: add a key, reveal it (correct plaintext returned), toggle scope, manage environments — same behavior as before.
- After adding a secret, its value in the Mongo `project_secrets` document is ciphertext, not readable plaintext (reviewer can spot-check the DB).
- With `DIALOCUS_SECRETS_KEY` unset, the Secrets tab shows a clear "locked" message and the rest of the app still works (projects, threads, chat unaffected).
- (Migration) On a host with existing `~/.dialocus/projects/*.json`, starting the server with the key set migrates those secrets into the DB (the Secrets tab shows the same keys); the local file is retained.
- (Manual / second-machine) A second backend with the same `DIALOCUS_SECRETS_KEY` and the same Atlas reads the same secrets. Note for reviewer — core multi-device behavior, needs a second host.

## Changes

<!-- Required: fill this in before closing the ticket -->
