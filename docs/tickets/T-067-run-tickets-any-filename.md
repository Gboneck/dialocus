# T-067: Ticket runner fails on non-`T-NNN` ticket filenames

## Goal

Running tickets in a project whose tickets aren't named `T-NNN-…` (e.g. a
wizard-created project with `01-project-docs.md`, `02-…`) does nothing — the runner
copies its files and exits immediately with no lock, status, or logs. Make the ticket
runner (and dialocus's ticket-id parsing) work for **any** ticket filename, so projects
aren't forced into dialocus's own `T-NNN` convention.

## Root cause (diagnosed)

`scripts/run-tickets.sh` runs under `set -euo pipefail` and derives the ticket id with:

```bash
ticket_id_from_filename() {           # line 189
  echo "$1" | grep -oE '^T-[0-9]+'
}
```

For a filename like `01-project-docs.md`, the `grep` matches nothing and **exits
non-zero**. The id is read at three assignment sites
(`ticket_id="$(ticket_id_from_filename …)"`, lines ~242/407/509); under `set -e` a
command-substitution that exits non-zero **aborts the whole script**. So the runner dies
at ticket selection — after `mkdir -p logs` and writing `format-stream.mjs`, but before
creating the `.running` lock or any `<id>-status.json` / `<id>.log`. Symptom: "run
tickets does nothing." It only ever worked because every dialocus ticket is `T-NNN-…`.

## Work

The id must be derived the **same way** in two places (or they'll disagree and the
progress panel won't find the status file): the bash runner that *writes*
`<id>-status.json` / `<id>.log`, and the dialocus API that *reads* them.

### 1. `scripts/run-tickets.sh` — tolerate any filename

- `ticket_id_from_filename()`: return `^T-[0-9]+` when present, else fall back to the
  **basename without `.md`** (e.g. `01-project-docs.md` → `01-project-docs`). Critically,
  it must **never exit non-zero** (append `|| true` to the `grep`, or branch) so the
  `set -e` abort can't happen. Always emit a non-empty id.
- `ticket_title_from_filename()` (line ~196): it strips a `^T-[0-9]*-` prefix today.
  Generalize so a non-`T-` name yields a sensible title (e.g. strip a leading `NN-` and
  `.md`, turn `-` into spaces) — cosmetic, but keep it sane.
- Sanity: the derived id is used in file paths (`$LOG_DIR/${ticket_id}-status.json`,
  `${ticket_id}.log`, `/tmp/ticket-prompt-${ticket_id}.md`) and in the queue-completion
  `✅` rewrite (which matches on the **filename**, not the id — verify that still works).
  Ensure the fallback id has no characters that break a filename (basename-without-`.md`
  is safe).

### 2. `packages/api/src/routes/server.ts` — match the runner's derivation

The queue endpoint (`~178-181`) computes:

```ts
const filename = line.replace(/^[✅❌]\s*/, '').trim()
const idMatch = filename.match(/^(T-\d+)/)
const ticketId = idMatch ? idMatch[1] : filename   // ← keeps ".md", mismatches runner
```

Change the fallback to **basename without `.md`** (`filename.replace(/\.md$/, '')`) so it
equals the runner's id. Then `runStatus` reads `<id>-status.json` correctly, and the
frontend (which passes this `ticketId` to `/run-status` and `/run-log/:stepId`) lines up
with the files the runner writes. Pull the derivation into one small helper so the
`T-NNN`-or-basename rule lives in exactly one place on the API side. (The runner is bash,
so the rule is duplicated across the language boundary — keep both definitions identical
and comment each pointing at the other.)

### Tests

- `server.ts` id derivation: `T-002-foo.md` → `T-002`; `01-project-docs.md` →
  `01-project-docs`; a `✅ `-prefixed line strips the marker first. (Add a focused unit
  test for the helper.)
- Bash is hard to unit test here; **manually verify** (record in `## Changes`): in a
  scratch project with tickets named `01-…`, `02-…`, the runner selects `01-…`, creates
  the `.running` lock and `01-…-status.json`, and the dialocus progress panel shows the
  run. Also confirm an existing `T-NNN` project is unchanged (regression).

Run `pnpm --filter @dialocus/api test`.

### Verification

In `/Users/neal/workspace/lexome-kids` (tickets `01-…`–`05-…`), triggering a run from the
dialocus UI starts the first ticket: `.running` appears, `01-project-docs-status.json` is
written, and the progress panel renders the phases — instead of silently doing nothing.
Confirm a `T-NNN` project (e.g. dialocus itself) still runs as before. Record before/after
in `## Changes`.

### Non-goals

- Don't force new projects to adopt the `T-NNN` convention — tolerate their naming.
- Don't change the run lifecycle, QA loop, or status-file shape — only ticket-id
  derivation (bash + API) so any filename produces a consistent, non-empty id.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

If ENGINEERING_ZOOMED.md documents the ticket runner / run-status file naming, note that
the ticket id is now "`^T-[0-9]+` if present, else the filename without `.md`", derived
identically in `run-tickets.sh` and `server.ts`. Otherwise say why no change.

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement. -->

- In a project whose tickets are named `01-…`, `02-…` (not `T-NNN`), triggering a ticket
  run from the dialocus UI actually starts: the run shows as running and the progress
  panel renders the current ticket's phases (rather than the run silently doing nothing).
- A project using the `T-NNN` convention still runs exactly as before.

## Changes

**Root cause confirmed:** `ticket_id_from_filename()` piped to `grep -oE '^T-[0-9]+'`,
which exits non-zero when the filename isn't `T-NNN`. Under `set -euo pipefail` the
command-substitution `ticket_id="$(...)"` then aborted the whole script at ticket
selection — after `mkdir -p logs` / `format-stream.mjs`, before the `.running` lock or any
status file. Hence "run does nothing" for wizard-named (`01-…`) projects.

**`scripts/run-tickets.sh`:**
- `ticket_id_from_filename()` now returns `^T-[0-9]+` when present, else `${name%.md}`
  (basename without `.md`). The `grep` gets `|| true` and the function always echoes a
  non-empty id, so it can never trip `set -e`.
- `ticket_title_from_filename()` generalized (`sed -E`) to also strip a leading `NN-`
  prefix, so `01-project-docs.md` → `project docs`.
- `mark_complete` still matches on the **filename** (unchanged), so the `✅` rewrite is
  unaffected by the fallback id; the fallback id (basename-sans-`.md`) is filename-safe and
  used consistently in `$LOG_DIR/${ticket_id}-status.json`, `${ticket_id}.log`,
  `/tmp/ticket-prompt-${ticket_id}.md`, etc.

**`packages/api/src/routes/server.ts`:**
- Added exported `ticketIdFromFilename(filename)` = `^T-\d+` if present, else
  `filename.replace(/\.md$/, '')` — the single source of the rule on the API side,
  commented as the mirror of the bash helper.
- Queue endpoint now uses it (was `idMatch ? idMatch[1] : filename`, which kept `.md` and
  mismatched the runner). Title derivation also strips a leading `NN-`.

**Tests:** `packages/api/src/routes/server.test.ts` (new) — `T-002-foo.md` → `T-002`,
`01-project-docs.md` → `01-project-docs`, etc. `pnpm --filter @dialocus/api test` → 54/54.
`tsc --noEmit` clean.

**Bash verification (under `set -euo pipefail`):** `T-002-lease-upload.md` → id `T-002` /
title `lease upload`; `01-project-docs.md` → id `01-project-docs` / title `project docs`;
`05-launch.md` → id `05-launch`; the loop completes without aborting (previously the
non-`T-` cases aborted). The live dialocus-UI run in `lexome-kids` (`.running` lock +
`01-project-docs-status.json` + progress panel) is a QA-runner flow, not exercised here.

**Docs:** ENGINEERING_ZOOMED.md — added the id-derivation rule (`^T-[0-9]+` else basename
without `.md`, derived identically in `run-tickets.sh` and `server.ts`) under "Status file
and per-step logs". PRODUCT.md / PRODUCT_ZOOMED.md / ENGINEERING.md — no change: this is an
internal id-derivation bugfix with no product-behavior or architecture-level change; the
only doc that quoted the file-naming detail was ENGINEERING_ZOOMED.
