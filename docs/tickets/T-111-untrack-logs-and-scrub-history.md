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

<!-- Required: fill this in before closing the ticket -->
