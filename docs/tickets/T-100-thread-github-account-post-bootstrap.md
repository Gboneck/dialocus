# T-100: Thread the project's GitHub account through post-bootstrap operations

## Goal
A project's linked `githubAccount` (T-097 schema field, set by bootstrap in
T-098 or by hand in T-099) must govern every post-bootstrap operation that
hits GitHub — deploy workflow dispatch/polling, pushing secrets to Actions,
and git network operations. Today these all run as the host's *active* gh
login, which is wrong the moment a project is linked to a different account.

Scope note: gh/git are the ONLY CLIs used post-bootstrap outside
`provisioning/` + `bootstrap/` (audited — no stray gcloud/firebase/atlas
call sites), so this ticket is gh/git threading only. Absent `githubAccount`
= today's behavior (host's active login), so legacy projects are unaffected
until they opt in via T-099.

Depends on T-097: `resolveGhEnv({ account, run })` in
`packages/api/src/provisioning/github.ts`, env support in `run()`, and the
`githubAccount`-aware `pushSecretsToGithub`.

## Work

### 1. Deploy routes — `packages/api/src/routes/deploy.ts`
The gh call sites (`gh workflow run` dispatch ~`:235`, `gh run list` poll
~`:116`, `gh run view` refresh ~`:281`) all already load the project doc.
Resolve `GH_TOKEN` via `resolveGhEnv({ account: project.githubAccount })` once
per request and pass the env into those `run` calls. A failed token
resolution surfaces as the endpoint's normal `{ ok: false, error }` shape —
tell the user which login is missing (e.g. "gh login <login> not authed on
this host"), never throw, never log the token.

### 2. Secrets routes — `packages/api/src/routes/secrets.ts`
- The push-github route passes `githubAccount: project.githubAccount` into
  `pushSecretsToGithub` (T-097 already extended the function for bootstrap).
- The reconcile read (`gh secret list` ~`:462`) gets the same env threading.

### 3. Git ops — `packages/api/src/git-ops.ts`
Network operations (clone, pull, push / push -u) authenticate over HTTPS via
the `gh auth git-credential` helper, which resolves env tokens first — so
threading `GH_TOKEN` env into those `run` calls pins them to the linked
account. Callers hold the project doc; extend the git-ops function signatures
with an optional `githubAccount` (or env) parameter following the module's
existing style. Local-only ops (status, diff, add, commit, branch reads) need
no threading; leave them alone. `env-capture.ts`'s `git ls-files` calls are
local-only — explicitly out of scope.

### 4. Tests
With an injected `run`, assert per call site: linked account set → gh/git
network invocations receive `GH_TOKEN` in env; no linked account → env
untouched; token resolution failure → clean `{ ok: false, error }` naming the
login, and no gh call is attempted with a missing token.

### 5. CLAUDE.md
Update the affected module docs (`git-ops.ts` header comment, routes area
CLAUDE.md if present): git network auth follows the project's linked
`githubAccount` via `GH_TOKEN`; the T-064 HTTPS-origin invariant is unchanged.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

Update these files when your ticket changes how something works — a state machine, a business rule, data shape, or a non-obvious constraint. The test: would someone reading the docs now have an accurate mental model of what you just built? If not, fix it.

If nothing needed updating, say why.

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement.
     Do not write test files, test utilities, or test infrastructure based on this section.
     These flows will be verified by a separate gstack QA agent after your implementation is complete. -->

- On a project with no linked GitHub account, deploy dispatch, secrets push to
  GitHub, and git pull/push from the Git tab all work exactly as before.
- On a project linked to a GitHub login that is NOT authed on this host,
  those operations fail with a clear message naming the missing login (no
  crash, no silent fallback to the active account).

## Changes

- **PRODUCT.md** — updated. The Linked Accounts sentence now states the GitHub
  identity actually *governs* every post-bootstrap GitHub operation (deploy
  dispatch/status, secrets push, git clone/pull/commit-push) and fails with a
  message naming a login that isn't authed here — no silent fallback. The
  clone/pull sentence now says HTTPS auth follows the project's linked GitHub
  login when set, else the host's active gh login.
- **PRODUCT_ZOOMED.md** — updated the T-099 "Linked Accounts" section: replaced
  the "deploy/secrets/git ops in T-100" forward reference with the delivered
  behavior — which operations the GitHub identity governs, the no-silent-fallback
  business rule, the remediation (`gh auth login` as that account or re-link),
  and that an absent link keeps active-login behavior (legacy unaffected).
- **ENGINEERING.md** — updated four bullets: Deploy (GH_TOKEN resolved once per
  request via `resolveGhEnv`, 400 naming the login before any gh call, lazy
  resolution on the status read), Secrets Store (push + reconcile run as the
  linked login), Git Setup (`githubAccount?` on clone/pull/commitAndPush, env
  token via `gh auth git-credential`), and the `projects` data-model line
  (githubAccount now governs post-bootstrap GitHub ops).
- **ENGINEERING_ZOOMED.md** — new "Post-bootstrap GitHub identity (T-100)"
  paragraph after the T-099 one: the three surfaces and their mechanics, the
  centralized login-naming error in `resolveGhEnv`, the shared
  `resolveGhTokenEnv` in secrets, deploy's switch to the shared injectable
  `run`, commitAndPush's fail-before-staging ordering, and what stays
  deliberately unthreaded (local-only git, env-capture).

Module docs also updated: `git-ops.ts` header (identity paragraph), `routes/git.ts`
header, `provisioning/CLAUDE.md` (resolveGhEnv error format + T-100 consumers).
No routes-area CLAUDE.md exists, so none to update.
