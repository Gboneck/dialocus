# T-053: Project env & secrets store

## Goal

Give each project a single, durable source of truth for its secrets so they stop being set into GitHub by agents and forgotten. Values live in a **local file outside every repo** (never committed, never in Mongo). From that file, dialocus can write the project's `.env`, push the values to GitHub Actions secrets, and **reconcile** against what's actually in GitHub — surfacing drift (secrets in GitHub that aren't tracked; tracked secrets not yet pushed; required secrets still missing).

Depends on T-052 for the `deploy-manifest.json` contract (the list of required/optional secret names). This ticket is the secrets management surface; T-054 adds the deploy trigger on top.

**Key constraint:** GitHub's API (`gh secret list`) returns secret **names + updated timestamps only — never values**. So the local file is the only place values can live; GitHub is write-only for values. "Reconcile" is therefore a name-level diff.

## Work

### Store (local, out-of-repo)
- Per-project JSON file at `~/.dialocus/projects/<projectId>.json`, holding `{ env: Record<string,string>, meta: { lastPushedAt?, lastReconciledAt? } }`. Resolve `~` via `os.homedir()`. Create the dir on first write (`mkdir -p`).
- Add a small module (e.g. `packages/api/src/secrets-store.ts`) with named-argument functions to read/write this file. One concern per file; this is the only thing that touches the secrets path. Do **not** put values in Mongo or log them.

### API (new routes, follow the patterns in `packages/api/src/routes/server.ts`)
- `GET /api/projects/:id/secrets` → returns the env **keys** and metadata, plus the manifest's required/optional names (read `<projectDir>/.dialocus/deploy-manifest.json`, falling back to dialocus's `templates/deploy/deploy-manifest.json`). **Never returns values** in the list response; the editor fetches a value on demand or the UI keeps unsaved edits client-side. Decide the least-surprising approach and document it — recommended: a separate `GET /api/projects/:id/secrets/:key` to reveal a single value behind an explicit "reveal" action.
- `PUT /api/projects/:id/secrets` → upsert/delete keys in the store (body is the full env map or a patch; pick one and validate with Zod).
- `POST /api/projects/:id/secrets/write-env` → write `<projectDir>/.env` from the store (`KEY=value\n`). Ensure `.env` is gitignored: if the project `.gitignore` doesn't contain `.env`, append it. Return what was written (keys only).
- `POST /api/projects/:id/secrets/push-github` → for each key (or a selected subset), run `gh secret set <KEY> --body <value>` with `cwd` = project dir (gh resolves the repo from the git remote). Update `meta.lastPushedAt`. Surface gh's stderr verbatim on failure (e.g. not authenticated, no remote).
- `GET /api/projects/:id/secrets/reconcile` → run `gh secret list --json name,updatedAt` (cwd = project dir), diff names against the store keys and the manifest. Return three buckets: `inGitHubNotTracked` (the forgotten ones), `trackedNotPushed`, `missingRequired`. Update `meta.lastReconciledAt`.

`gh` is assumed installed + authenticated on the host (same prerequisite as the `claude` CLI). Any gh failure returns a structured `{ error }` with the gh message — don't swallow it.

### UI — new "Secrets" subtab in Project Settings (`packages/app/src/components/project-settings.tsx`)
- Add `'secrets'` to the `SettingsTab` union and a tab button next to Overview/Tickets/Context.
- Masked key/value editor (rows of `KEY` + password-style value input with a reveal toggle; add/remove rows). Server state via TanStack Query; unsaved edits in local component/draft state only.
- Buttons, each with FRONTEND.md feedback (disabled/loading + success/error toast or inline message):
  - **Save** (PUT secrets)
  - **Write .env** (write-env)
  - **Push to GitHub** (push-github)
  - **Reconcile** (reconcile) → render the three drift buckets clearly; "in GitHub but not tracked" is the important one (the forgotten secrets) — make it visually prominent.
- Show required-but-missing secrets from the manifest inline (so a new project sees exactly what it still needs).

Follow the existing dark Tailwind styling in `project-settings.tsx` for visual consistency. Don't introduce a component library the codebase doesn't already use.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview. (Likely: add secrets management to "What's Built".)

**PRODUCT_ZOOMED.md** — business rules / constraints: the values-never-in-Mongo rule, GitHub being write-only for values, the drift buckets.

**ENGINEERING.md** — engineering overview: add a "Secrets Store" subsystem (local out-of-repo file, gh-backed push/reconcile, .env write).

**ENGINEERING_ZOOMED.md** — file path/shape, the `gh secret set`/`gh secret list` mechanics, the reveal-value flow, the gitignore safeguard.

Update these when your ticket changes how something works. If nothing needed updating, say why.

## QA Flows

<!-- Verified by a separate gstack QA agent. Do not write test infrastructure from this. -->

- User opens a project's Secrets tab, adds a key/value, Saves, and sees success feedback; reopening shows the key present (value masked).
- User clicks Write .env and the project's `.env` is created/updated with the saved keys (and `.env` is gitignored).
- User clicks Reconcile and sees the three drift buckets, including any secrets that exist in GitHub but aren't tracked locally.
- A new project with no secrets shows the required secrets (from the deploy manifest) as missing.

## Changes

**Built.** Per-project secrets store: a local out-of-repo file is the single source of truth for a project's env/secrets, with `.env` write, GitHub Actions push, and a name-level reconcile against GitHub.

- **Store** (`packages/api/src/secrets-store.ts`): the only module that touches the secrets path. `readSecretsStore`/`writeSecretsStore` (named args) over `~/.dialocus/projects/<projectId>.json`, shape `{ env, meta: { lastPushedAt?, lastReconciledAt? } }`, validated by a Zod `SecretsStoreSchema`. Missing file → empty store; corrupt file → throws. Dir is `mkdir -p`'d on first write. Values never go to Mongo, never logged.
- **API** (`packages/api/src/routes/secrets.ts`, registered in `index.ts`): `GET /secrets` (keys + meta + manifest required/optional + missingRequired — **never values**), `GET /secrets/:key` (reveal one), `PUT /secrets` (patch `{ set?, remove? }`), `POST /secrets/write-env` (writes `.env`, appends `.env` to `.gitignore` if missing), `POST /secrets/push-github` (`gh secret set --body-file -`, value via stdin; surfaces gh stderr verbatim), `GET /secrets/reconcile` (`gh secret list --json name,updatedAt` → three drift buckets). Manifest read from `<projectDir>/.dialocus/deploy-manifest.json`, falling back to dialocus's `templates/deploy/deploy-manifest.json`.
- **UI** (`packages/app/src/components/secrets-settings.tsx`, wired into `project-settings.tsx` as a new `'secrets'` subtab; client methods in `api.ts`): masked key/value editor with per-row reveal, add/remove, required-but-missing chips that pre-fill a row, and Save / Write .env / Push to GitHub / Reconcile buttons each with loading + success/error feedback. Reconcile renders the three buckets with "in GitHub but not tracked" made visually prominent.

**Decisions.**
- `PUT /secrets` is a **patch** (`set`/`remove`), not a full-map replace — the masked editor only knows revealed/typed values, so a full-map PUT would clobber untouched secrets.
- Reveal is a **separate per-key GET**; the list endpoint never returns values.
- Tracked rows have a read-only KEY (rename = remove + add) to keep patch/diff unambiguous.

**Docs updated.** PRODUCT.md (What's Built — secrets tab), PRODUCT_ZOOMED.md (new "Secrets Store" section: values-never-in-Mongo, GitHub write-only for values, the three drift buckets), ENGINEERING.md (Secrets Store subsystem bullet), ENGINEERING_ZOOMED.md (new "Secrets Store" section: file path/shape, gh mechanics, reveal flow, gitignore safeguard, route-ordering note).
