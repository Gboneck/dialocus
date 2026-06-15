# T-065: Gate bootstrap on gh `workflow` token scope

## Goal

After the bootstrap repo pushes over HTTPS (T-064), the GitHub step fails at the very
end with:

```
! [remote rejected] main -> main (refusing to allow an OAuth App to create or update
workflow `.github/workflows/deploy.yml` without `workflow` scope)
```

The initial commit includes the scaffolded `.github/workflows/deploy.yml`, and GitHub
**refuses to push workflow files with an OAuth token that lacks the `workflow` scope**.
The host's `gh` token here has `repo` but not `workflow` (`gh auth status` → `Token
scopes: 'admin:public_key', 'gist', 'read:org', 'repo'`). Catch this **in the wizard's
CLI login gate**, with the exact remediation, instead of failing after all cloud
resources are already provisioned.

This is the **pair to T-064**: once the push uses the gh OAuth token over HTTPS, the
token must carry `workflow` scope. (SSH key pushes aren't subject to the OAuth
workflow-scope rule, which is why this only surfaces with the HTTPS switch.) Both should
land together.

## Work

### 1. Report gh token scopes in the auth check

In `packages/api/src/provisioning/auth.ts`, `gh auth status` already prints the scope
line:

```
  - Token scopes: 'admin:public_key', 'gist', 'read:org', 'repo'
```

Add a **pure parser** (split out for tests, like `parseGhLogin`) that extracts the
scope list from that line, and extend the gh `CliStatus` with the scopes (or a derived
`hasWorkflowScope: boolean`). `checkGh` already runs `gh auth status`; parse scopes from
the same output (it's on stdout/stderr depending on version — parse the combined string,
as `parseGhLogin` already does). Keep the never-throw contract.

Expose it through `GET /api/provisioning/auth` so the wizard can see it. Suggested shape:
`gh: { installed, authed, account?, scopes?: string[], hasWorkflowScope?: boolean }`.

### 2. Gate the wizard on the `workflow` scope

In `packages/app/src/components/bootstrap/cli-gate-step.tsx`, gh is a **required** CLI.
Today it's satisfied by `authed`. Also require `hasWorkflowScope`: if gh is authed but
lacks `workflow`, treat the gate as **not satisfied for gh** and show a remediation line
with the exact command:

```
gh auth refresh -h github.com -s workflow
```

plus the **Re-check** button (already there) so the user re-runs the auth check after
refreshing. Mirror how a not-authed CLI is presented — same row, a clear "missing
`workflow` scope — run: …" message. "Next" stays disabled until gh is both authed and
has the scope.

`repo` scope is also required to create the repo; gh has it here, but include it in the
same required-scopes check so a future missing-`repo` token is caught the same way.
(Required gh scopes: `repo`, `workflow`.)

### 3. Backstop in the GitHub step (clear error, not a raw git reject)

In the `createGithubRepo` orchestration step / `github.ts`, if the push still fails with
the workflow-scope rejection (e.g. the user bypassed the gate via the API), surface a
**clear, actionable** step `error` — "GitHub token is missing the `workflow` scope;
run `gh auth refresh -h github.com -s workflow` and Resume" — rather than the raw git
message. Detect it by matching the `without `workflow` scope` text in stderr. This keeps
the run resumable with a fix the user can act on.

### Testing

- Pure scope parser: `Token scopes: 'admin:public_key', 'gist', 'read:org', 'repo'` →
  `['admin:public_key','gist','read:org','repo']`, `hasWorkflowScope` false; a line
  including `'workflow'` → true; missing line → `[]` / false. Inject `run` for `checkGh`
  asserting `hasWorkflowScope` flows through. (`provisioning.test.ts`.)
- GitHub step backstop: an injected push result whose stderr contains the workflow-scope
  rejection → the step's `error` is the friendly remediation message, status `failed`
  (run stays resumable). (`bootstrap.test.ts`.)
- Frontend: gh authed but `hasWorkflowScope: false` → gh row shows the refresh command
  and "Next" is disabled; after a Re-check returns `true`, the gate passes.

Run `pnpm --filter @dialocus/api test`. Per STANDARDS, visually verify the gate's
missing-scope state at mobile + desktop.

### Non-goals

- Don't run `gh auth refresh` from the API — like the other logins, the user runs it in
  their terminal; the wizard only detects + instructs + re-checks.
- Don't drop the `deploy.yml` from the initial commit to dodge the scope — the workflow
  is a required deliverable and would need the scope to push eventually anyway.
- Depends on / pairs with **T-064** (HTTPS remote). Land both before declaring the
  bootstrap GitHub step working end-to-end.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

At minimum: in the host-prerequisites / auth-gate documentation (ENGINEERING_ZOOMED.md
and `provisioning/CLAUDE.md`), note that `gh` must have **`repo` + `workflow`** scopes
(the bootstrap pushes a GitHub Actions workflow), how the scope is detected, and the
`gh auth refresh -h github.com -s workflow` remediation.

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement. -->

- In the wizard's CLI login gate, when `gh` is authenticated but its token lacks the
  `workflow` scope, the gh row shows it's missing the scope with the exact
  `gh auth refresh -h github.com -s workflow` command, and "Next" is blocked until a
  Re-check shows the scope present.
- With a `workflow`-scoped gh token, the gate passes and the bootstrap GitHub step pushes
  the initial commit (including `.github/workflows/deploy.yml`) without rejection.

## Changes

**Code:**
- `packages/api/src/provisioning/auth.ts` — new pure `parseGhScopes` (pulls quoted
  scopes off the `gh auth status` `Token scopes:` line); new `GhStatus = CliStatus &
  { scopes?; hasWorkflowScope? }`; `AuthStatus.gh` widened to `GhStatus`; `checkGh`
  now parses scopes from the combined stdout+stderr and sets
  `hasWorkflowScope = scopes.includes('workflow')`. Flows through the unchanged
  `GET /api/provisioning/auth`.
- `packages/app/src/api.ts` — mirrored `GhStatus`; `AuthStatus.gh: GhStatus`.
- `packages/app/src/components/bootstrap/cli-gate-step.tsx` — gh's `CLIS` entry gains
  `requiredScopes: ['repo','workflow']`; new `missingScopes`/`cliSatisfied` helpers;
  `requiredReady` now derives from `CLIS.every(required → cliSatisfied)`; `CliRow`
  renders a third "authed-but-missing-scope" state (amber, `AlertTriangle` "Scope")
  showing `gh auth refresh -h github.com -s <missing>`, keeping **Next** disabled.
- `packages/api/src/bootstrap/steps.ts` — new pure `describePushError` backstop;
  `createGithubRepo` rewrites the raw `without `workflow` scope` git reject into the
  `gh auth refresh …` remediation (status stays `failed`/resumable).

**Tests (`pnpm --filter @dialocus/api test` → 50/50):**
- `provisioning.test.ts` — `parseGhScopes` cases; `checkAuthStatus` deepEqual updated
  for the new gh fields; a new test asserting `hasWorkflowScope:false` when the token
  lacks `workflow`.
- `bootstrap.test.ts` — injected workflow-scope push reject → `createGithubRepo`
  error is the `gh auth refresh …` remediation, run `failed`.

**Docs:** ENGINEERING_ZOOMED.md (auth.ts gh scopes paragraph + `GhStatus` shape),
`provisioning/CLAUDE.md` (host-prereq gh `repo`+`workflow` note), PRODUCT_ZOOMED.md
(gate blocks on missing scope with the refresh remediation). PRODUCT.md and
ENGINEERING.md left unchanged — the scope nuance is detail captured in the *_ZOOMED
files; the overviews already note the gh login gate.
