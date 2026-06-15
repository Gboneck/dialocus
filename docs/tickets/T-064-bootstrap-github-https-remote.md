# T-064: Bootstrap GitHub push fails — use HTTPS remote, not SSH

## Goal

The bootstrap wizard's **"Create GitHub repo + initial commit"** step fails with:

```
ERROR: Repository not found. fatal: Could not read from remote repository.
Please make sure you have the correct access rights and the repository exists.
```

even though the repo **is** created and the initial commit **is** made — only the
`git push` fails. Make the bootstrap push reliably over HTTPS using the `gh`
credential helper, so it authenticates as the same account that created the repo.

## Root cause (diagnosed on the failing machine)

- `ensureRepo` runs `gh repo create <name> --<vis> --source <dir> --remote origin`.
  `gh` wires `origin` using the host's configured git protocol, which here is **ssh**
  (`gh auth status` → "Git operations protocol: ssh"), so origin becomes
  `git@github.com:nealfwilliams/lexome-kids.git`.
- `pushInitialCommit` then runs `git push -u origin main` over **SSH**. But the host's
  SSH key authenticates as a **different GitHub account** than the `gh`-authed one:
  `ssh -T git@github.com` → `Hi lexome-neal!`, whereas `gh` is authed as
  `nealfwilliams` (the repo's owner). The SSH identity has no access to
  `nealfwilliams/lexome-kids`, so GitHub returns the misleading **"Repository not
  found"** (it hides existence from unauthorized SSH).
- `gh` itself works throughout because it authenticates over **HTTPS with its OAuth
  token**, and `git config` already has the credential helper
  `credential.https://github.com.helper = !gh auth git-credential`. So an HTTPS push
  would authenticate as `nealfwilliams` — the correct owner — with no SSH key involved.

Net: relying on SSH couples the push to whatever SSH identity the host (or the
headless API daemon) happens to have, which can mismatch the `gh` account that owns
the repo. The repo is created via `gh` (HTTPS), so the push should use the same path.

## Work

In `packages/api/src/provisioning/github.ts`:

### 1. Wire `origin` as HTTPS in `ensureRepo`

After creating the repo, ensure `origin` is the **HTTPS** URL
(`https://github.com/<owner>/<repo>.git`), not SSH — so `pushInitialCommit`
authenticates via the `gh auth git-credential` helper as the `gh`-authed owner.

- Resolve the owner: if `name` is `owner/repo`, use that owner; if `name` is bare, the
  owner is the `gh`-authed login (`gh api user --jq .login`). The repo name is the last
  path segment. (Capturing it from `gh repo create`'s output / `gh repo view <name>
  --json url` is also fine — pick the simplest reliable source and normalize to the
  `https://github.com/<owner>/<repo>.git` form.)
- Set it explicitly: after `gh repo create`, run
  `git -C <dir> remote set-url origin https://github.com/<owner>/<repo>.git` (create the
  remote if `gh` didn't, set-url if it did). Don't leave an `git@github.com:` SSH origin.

### 2. Also normalize origin in the already-exists branch

`ensureRepo`'s view-first branch currently returns `{ created: false }` **without
touching `origin`**. On a resumed run (or when the repo already exists — which is now
the case for the failed `lexome-kids`), the stale SSH origin would still be used and the
push would fail again. In the exists branch, ensure `origin` is present and set to the
HTTPS URL too, so resume succeeds. This makes `ensureRepo` idempotently leave a correct
HTTPS `origin` whether or not it created the repo.

### 3. Keep `pushInitialCommit` as-is (HTTPS now flows through it)

No change needed to the commit/push logic — with origin on HTTPS, `git push -u origin
<ref>` uses the credential helper. (Optionally add `-c credential.helper=...` hardening
only if needed; prefer relying on the already-global helper.)

### Why not "just push over SSH" or force `gh`'s protocol

- We can't assume the host's SSH identity matches the `gh` account; here it doesn't.
  HTTPS-via-gh-token is the identity that created the repo, so it's the correct, robust
  choice for a headless server flow.
- Don't mutate the user's global `gh config git_protocol` — that's their machine
  setting. Scope the fix to the bootstrap repo's `origin` only.

### Tests

In `provisioning.test.ts`, with an injected `run`:
- `ensureRepo` (create branch): asserts it issues a `git remote set-url origin
  https://github.com/<owner>/<repo>.git` (or equivalent) and never leaves an
  `git@github.com:` SSH URL. Bare name → owner from authed login; `owner/repo` → that
  owner.
- `ensureRepo` (exists branch, `gh repo view` code 0): still normalizes `origin` to the
  HTTPS URL and returns `created: false`.
- `pushInitialCommit` unchanged behavior (upstream-exists → no-op; no HEAD → commit then
  push) still holds with the injected run.

Run `pnpm --filter @dialocus/api test`.

### Verification

Re-run the wizard end-to-end (or **Resume** the existing failed `lexome-kids` run): the
GitHub step pushes successfully over HTTPS and the run proceeds to "Push secrets to
GitHub Actions." Confirm `git -C <projectDir> remote get-url origin` is the
`https://github.com/...` form. Record before/after in `## Changes`.

### Non-goals

- Don't change the secret-push step (`gh secret set` already uses gh's HTTPS auth).
- Don't touch the user's global git/gh config. Scope to the project's `origin`.
- Out of scope (note for the user, not this ticket): there are duplicate `lexome-kids`
  project records from earlier attempts, one with a stale `/home/neal/...` directory —
  cleanup is separate.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

If ENGINEERING_ZOOMED.md documents the GitHub provisioning step, note that the bootstrap
repo's `origin` is pinned to HTTPS so the push authenticates via the `gh` credential
helper (independent of the host's SSH identity / git protocol). Otherwise say why no
change.

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement. -->

- Running the bootstrap wizard through the GitHub step creates the repo and pushes the
  initial commit successfully, then advances to pushing secrets — no "Repository not
  found" error.
- Resuming a run whose repo already exists still succeeds (origin is normalized to HTTPS
  and the push completes or no-ops).

## Changes

**What changed.** `ensureRepo` (`packages/api/src/provisioning/github.ts`) now pins the
project's `origin` to the HTTPS URL `https://github.com/<owner>/<repo>.git` in **both**
branches — after `gh repo create` and on the view-first exists branch (resume case) — via
a new internal `pinOriginToHttps` (`git remote set-url origin <url>`, falling back to
`remote add origin <url>` if no origin exists yet). The owner/repo are resolved by a pure
`resolveHttpsRemote`: `<repo>` is the last path segment of `name`; `<owner>` is the
explicit owner for `owner/repo`, or the gh-authed login (`gh api user --jq .login`) for a
bare name. `pushInitialCommit` is unchanged — with origin on HTTPS, its existing
`git push -u origin <ref>` now authenticates through the global `gh auth git-credential`
helper as the repo's owner.

**Before → after.** Before: `origin` was left as whatever `gh repo create` wired using
the host's git protocol (here **SSH**: `git@github.com:nealfwilliams/lexome-kids.git`), so
`git push` authenticated as the host's SSH identity (`lexome-neal`), which had no access
to `nealfwilliams/lexome-kids` → misleading "Repository not found." After:
`git -C <projectDir> remote get-url origin` →
`https://github.com/nealfwilliams/lexome-kids.git`, and the push authenticates as the
`gh`-authed owner. The exists branch now normalizes a stale SSH origin too, so resuming
the already-created `lexome-kids` run succeeds.

**Scope.** Only the project repo's `origin` is touched — the user's global git/gh config
(including `gh config git_protocol`) is never modified. The secret-push step is unchanged.

**Files changed:**
- `packages/api/src/provisioning/github.ts` — `resolveHttpsRemote` + `pinOriginToHttps`
  helpers; `ensureRepo` pins origin to HTTPS in both branches.
- `packages/api/src/provisioning/provisioning.test.ts` — replaced the exists-branch test
  with one asserting HTTPS normalization; added create-branch (bare-name → authed owner)
  and `remote add` fallback tests. **45/45 pass.**
- `ENGINEERING_ZOOMED.md` — `github.ts` entry documents the HTTPS origin pin and why.
- `packages/api/src/provisioning/CLAUDE.md` — `github.ts` bullet notes the HTTPS pin.
- `docs/tickets/queue.txt` — T-064 marked ✅.

**Docs decisions:** PRODUCT.md / PRODUCT_ZOOMED.md — no change (no product-facing behavior
change; this is an internal auth-path fix for the existing GitHub step). ENGINEERING.md —
no change (the overview doesn't describe per-primitive remote wiring; the detail belongs in
ENGINEERING_ZOOMED.md, which was updated).
