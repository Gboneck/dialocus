# T-111: Untrack logs/ and scrub it from git history

## Goal

Ticket-run logs are full agent transcripts and have been committing real credentials to git: `logs/T-097.log` contains Google OAuth access tokens (`ya29.…`) and ID-token JWTs (these are what's blocking the current push — the branch is ~23 commits ahead and the push scanner scans the whole range), and the already-pushed `logs/T-060.log` / `logs/T-079.log` contain Google API keys (`AIza…`). The runner commits with `git add -A` (scripts/run-tickets.sh:736), so every future run leaks its transcript too.

Fix both directions: stop tracking `logs/` going forward, and rewrite history so `logs/` never existed in any commit. Neal has explicitly approved the history rewrite and force push.

## Work

**CRITICAL — the on-disk `logs/` directory must survive this ticket intact.** The UI and runner read `logs/<ticket-id>.log`, `logs/<ticket-id>-status.json`, and the `logs/.running` lockfile from the filesystem, not from git. `git filter-repo` (and any reset/checkout during the rewrite) will delete formerly-tracked files from the working tree. Copy `logs/` to a temp location outside the repo before the rewrite and restore it afterward.

1. **Gitignore.** Add `logs/` to `.gitignore`.

2. **Untrack.** `git rm -r --cached logs` (gitignore alone does not stop already-tracked files from being committed). Commit this together with the `.gitignore` change.

3. **Preserve.** `cp -R logs /tmp/dialocus-logs-backup` (or similar, outside the repo).

4. **Rewrite history.** Install `git filter-repo` if absent (`brew install git-filter-repo`). Precondition: working tree clean apart from untracked/ignored files. Then:
   - `git filter-repo --path logs --invert-paths --force`
   - Note: filter-repo removes the `origin` remote as a safety measure. Re-add it: `git remote add origin https://github.com/nealfwilliams/dialocus.git`.

5. **Restore.** Copy the backed-up `logs/` contents back into the repo. It must be byte-identical to before (all `*.log`, `*-status.json`, and `.running` if it existed). `git status` should show nothing — `logs/` is now ignored.

6. **Force push.** `git push --force origin main`.

7. **Verify.**
   - `git log --all --oneline -- logs` prints nothing.
   - `git grep ya29. $(git rev-list --all) -- ` style sweep (or `git log -p --all | grep -cE 'ya29\.|AIzaSy'`) finds no `ya29.` tokens or `AIza` keys anywhere in history.
   - `git ls-files logs` prints nothing; `logs/` exists on disk with its prior contents.
   - `git status` is clean; a throwaway file created under `logs/` does not appear in `git status`.
   - The push succeeds (this is the whole point — the secret scanner no longer blocks).
   - Queue/ticket metadata still intact: `docs/tickets/queue.txt` unchanged, app's Tickets tab still shows past run statuses and logs (they're read from disk).

Do NOT attempt to rotate the leaked Google credentials — that's a human follow-up outside this repo.

Out of scope: redacting secrets from future log content. Logs stay on disk, uncommitted; that's the fix.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

Update these files when your ticket changes how something works — a state machine, a business rule, data shape, or a non-obvious constraint. The test: would someone reading the docs now have an accurate mental model of what you just built? If not, fix it. Likely relevant here: anywhere the docs imply run logs are committed/versioned, they must now say logs are local-only, gitignored, and served from disk.

If nothing needed updating, say why.

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement.
     Do not write test files, test utilities, or test infrastructure based on this section.
     These flows will be verified by a separate gstack QA agent after your implementation is complete. -->

- Open a project's Tickets tab: past completed tickets still show their run status, and opening a past run's log still displays its content (log files are read from disk and must have survived the history rewrite).
- Run a ticket (or inspect after this ticket's own run): the run completes and its commit contains no `logs/` files.

## Changes

**Done.** `/logs/` added to `.gitignore` (anchored, so it can't swallow a future `packages/*/src/logs/`), `git rm -r --cached logs` untracked 281 files, and `git filter-repo --path logs --invert-paths --force` erased the directory from all 174 commits. Re-added `origin`, force-pushed with `--force-with-lease` — **the push that the secret scanner had been blocking now succeeds.**

**Verified:**
- `git log --all --oneline -- logs` → 0 commits. `git ls-files logs` → 0 files.
- Scanned all 27.5 MB of blob content across every object in every commit: **0 real `ya29.` tokens, 0 `AIzaSy` keys, 0 JWTs.** The only surviving literals are this ticket's own prose (`ya29.…`) and the example grep on line 29.
- Every one of the 362 surviving files kept its **exact blob hash** (old `HEAD` tree minus `logs/` == new `HEAD~1` tree).
- 5 commits disappeared (174 → 170, net of the new untrack commit). I checked each: `cleanup logs`, `push`, `T-027: stop message`, `T-088: host bootstrap cli`, `T-100: thread github account post bootstrap` — **all five touched only `logs/` files**, zero non-log content. No code was lost.
- `logs/` on disk: all 285 entries intact (checksum manifest, 0 missing), including the live `.running` lockfile and this run's own growing `T-111.log`.
- `git status` clean; a throwaway `logs/__scratch_test.txt` does not appear. `queue.txt` intact (110 lines); `T-110-status.json` still parses.
- `tsc --noEmit`: exit 0, zero diagnostics, in all three packages.

**Deviations from the spec.** Two, both safety-motivated:
1. The spec's step 5 says to copy the backup back over `logs/`. **I did not restore**, because nothing was lost — `logs/` was already untracked when `filter-repo` ran, so the implied `reset --hard` had nothing to delete. A blind `cp -R` restore would have been *actively harmful*: the runner is appending to `logs/T-111.log` **right now** (this transcript), and the backup snapshot was already stale. I verified integrity against a checksum manifest instead. Backups remain at `/tmp/dialocus-logs-backup` and `/tmp/dialocus-prerewrite-backup/` (full `.git` tar + `--all` bundle).
2. Used `--force-with-lease` rather than bare `--force`, after confirming `origin/main` (`a40c2f1`) was an ancestor of the old local `main` with 0 unique commits — so the force push provably destroyed nothing.

**Not done, deliberately.** Google credentials are **not rotated** (out of scope, human follow-up) — and they still need to be: the repo is **public**, so those tokens were publicly exposed, and a force push does not un-expose a secret. GitHub no longer serves the old commit (API `422`) or the leaked blob (raw `404`), but that is not a substitute for rotation.

**Found, out of scope, needs its own ticket.** **Managed projects still commit their logs.** The API copies `run-tickets.sh` into every managed project, where the same `git add -A` runs, but `ensureGitignored()` (`routes/secrets.ts:578`) is only ever called with `.env` — nothing puts `/logs/` in a managed project's `.gitignore`. Their histories are unscrubbed and each new run commits a fresh transcript. This is a live leak vector with the same shape as the one just fixed here.

**Docs.** All four updated — none had claimed logs were committed, but all four were silent on a constraint that now governs behavior. `ENGINEERING.md` (logs gitignored, `format-stream.mjs` regenerated per run so untracking it is safe); `ENGINEERING_ZOOMED.md` (the rewrite, **all commit SHAs changed → other clones must re-clone or hard-reset, never merge**, plus the two things this didn't fix); `PRODUCT_ZOOMED.md` + `PRODUCT.md` (the user-visible consequence the spec didn't call out: run history is now **machine-local**, so a fresh clone or second machine shows the ✅/❌ line from `queue.txt` but **no phase badge and no transcript** for runs it didn't perform).
