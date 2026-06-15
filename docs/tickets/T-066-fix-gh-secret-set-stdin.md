# T-066: Fix `gh secret set` push — invalid `--body-file` flag

## Goal

The bootstrap wizard's final step, **"Push secrets to GitHub Actions,"** fails with:

```
unknown flag: --body-file
Usage: gh secret set <secret-name> [flags]
```

`gh secret set` has **no `--body-file` flag** — it reads the value from **standard
input** when `--body` is not given (verified on `gh` 2.86.0; flags are `-b, --body` and
`-f, --env-file` only). The push path passes `--body-file -`, which `gh` rejects. Fix the
invocation to pipe the value via stdin.

This is the **existing** secrets-store push path (T-053), which the bootstrap `pushSecrets`
step reuses — so the same bug also breaks the **Secrets tab → "Push to GitHub"** button
on this `gh` version. One fix covers both.

## Work

In `packages/api/src/routes/secrets.ts`, the `push-github` handler calls
(`secrets.ts:~340`):

```ts
const result = await runGh({
  args: ['secret', 'set', key, '--body-file', '-'],
  cwd: dir,
  input: prodResolved[key],
})
```

`--body-file -` is not a valid `gh secret set` flag. Since the value is already supplied
on **stdin** via `input`, simply **drop the `--body-file -` args** — `gh secret set <key>`
reads the value from stdin when `--body` is absent:

```ts
const result = await runGh({
  args: ['secret', 'set', key],
  cwd: dir,
  input: prodResolved[key],
})
```

This preserves the important property that the secret value goes via **stdin, never
argv** (so it never lands in the process list) — that was the original intent;
`--body-file -` was just the wrong way to express it.

Grep the codebase for any other `--body-file` used with `gh secret` and fix those the
same way (the secret push is the known one; confirm there are no others).

### Tests

- The `push-github` test (in the secrets route tests) with an injected/faked `gh runner`:
  assert the args are `['secret', 'set', <key>]` with **no `--body-file`**, and that the
  value is passed via `input` (stdin), for each pushed key. If there's no existing test
  harness for this route, add a focused one that captures the `runGh` calls.
- Confirm a non-zero `gh` result still surfaces `{ error, pushed }` as before (error
  handling unchanged).

Run `pnpm --filter @dialocus/api test`.

### Verification

With a repo that has prod secrets in the store, **"Push to GitHub"** (Secrets tab) and
the bootstrap **pushSecrets** step both succeed: `gh secret list` shows the pushed names.
For the in-flight `lexome-kids` run, Resume re-enters at `pushSecrets` and completes.
Record before/after in `## Changes`.

### Non-goals

- Don't change which secrets are pushed, the prod-env resolution, or the reconcile/list
  logic — only the `gh secret set` invocation.
- Don't switch to `--body "<value>"` (that would put the secret value in argv / process
  list). Stdin is correct.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

This is a one-line CLI-invocation fix. If ENGINEERING_ZOOMED.md documents the secret push
(`gh secret set`), note it reads the value from stdin (no `--body-file`). Otherwise say
why no change.

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement. -->

- On a project with prod secrets configured, clicking "Push to GitHub" in the Secrets tab
  pushes them without a `gh` flag error; `gh secret list` shows the names.
- The bootstrap wizard's "Push secrets to GitHub Actions" step completes successfully
  (no "unknown flag: --body-file").

## Changes

**Before:** `pushSecretsToGithub` ran `gh secret set <key> --body-file -`. On `gh`
2.86.0 (`--body-file` is not a `gh secret set` flag) this fails immediately with
`unknown flag: --body-file`, so both the Secrets tab "Push to GitHub" button and the
bootstrap `pushSecrets` step error out before pushing anything.

**After:** the invocation is `gh secret set <key>` — the value is still supplied on
**stdin** via `runGh`'s `input`, which is how `gh secret set` reads the value when
`--body` is absent. The secret value never lands in argv / the process list (the
original intent; `--body-file -` was just the wrong way to express it).

**Scope of fix:** only the `gh secret set` invocation (and its comment) changed. The
prod-env resolution, which keys are pushed, and the reconcile/list logic are untouched.
Grepped the codebase for `--body-file` — the only two hits were this call and its
explanatory comment; both fixed. No other `gh secret` calls use `--body-file`.

**Testing:** `pushSecretsToGithub` now accepts an injectable `gh` runner (defaulting to
the real `runGh`), matching the provisioning module's DI pattern. New focused test in
`packages/api/src/routes/secrets.test.ts` (real on-disk store, faked gh runner):
- asserts each call's args are exactly `['secret', 'set', <key>]` with **no
  `--body-file`**, and that each key's resolved value is passed via `input` (stdin);
- asserts a non-zero `gh` result still surfaces `{ ok: false, error, pushed }` with the
  keys that got through before the failure.

`pnpm --filter @dialocus/api test` → 52/52 pass. `tsc --noEmit` clean (api).

Live before/after on `lexome-kids` (Resume re-entering at `pushSecrets`) and the
`gh secret list` confirmation are left to the QA runner per ## QA Flows.
