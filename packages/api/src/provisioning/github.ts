import { run as defaultRun, cliError } from './cli.js'
import type { RunFn, ProvisionResult } from './cli.js'

/**
 * GitHub provisioning primitives (`gh` / `git`). Idempotent and never-throws.
 *
 * Identity (T-097): gh has NO per-command account flag, so running as a chosen
 * login works by resolving that login's token (`gh auth token --user <login>`)
 * and passing it as `GH_TOKEN` in the child's env. Both gh commands and
 * `gh auth git-credential` (git's HTTPS credential helper — T-064) resolve env
 * tokens ahead of the keyring, so `git push` follows the same identity. The
 * token is a secret: env only, never argv, never logged, never stored. The
 * host's active gh login is never switched (`gh auth switch`).
 *
 * NOTE: pushing secrets to GitHub Actions is NOT here — it reuses the existing
 * `POST /api/projects/:id/secrets/push-github` path (`gh secret set`). This
 * module only creates the repo and lands the initial commit.
 */

export type RepoVisibility = 'private' | 'public'

// The env every gh/git call in one primitive invocation shares. Empty when no
// account was chosen (today's implicit-active behavior).
export type GhEnv = Record<string, string>

/**
 * Resolve the env that makes gh/git act as `account`. No account → empty env
 * (the active login). A resolution failure (e.g. that login is no longer
 * authed) surfaces as `{ ok: false, error }` like any other primitive failure;
 * the error always names the missing login so the user knows which
 * `gh auth login` to run (T-100 — deploy/secrets/git surface this verbatim).
 */
export async function resolveGhEnv({
  account,
  run = defaultRun,
}: {
  account?: string
  run?: RunFn
}): Promise<{ ok: true; env: GhEnv } | { ok: false; error: string }> {
  if (!account) return { ok: true, env: {} }
  const token = await run({ cmd: 'gh', args: ['auth', 'token', '--user', account] })
  const value = token.stdout.trim()
  if (token.code !== 0 || !value) {
    const detail = token.code !== 0 ? cliError(token) : 'gh auth token returned no token'
    return { ok: false, error: `gh login ${account} not authed on this host (${detail})` }
  }
  return { ok: true, env: { GH_TOKEN: value } }
}

// Resolve the HTTPS clone URL + the portable `owner/repo` identity for `name`
// ("owner/repo" or bare). The repo name is the last path segment; for a bare name
// the owner is the gh-authed login (`gh api user` — under `env`'s token when an
// account was chosen), so it matches the account `gh repo create` used. The
// resolved `ownerRepo` is what bootstrap persists on the project so a fresh
// machine can clone it (T-071). Returns undefined if the owner can't be resolved.
async function resolveHttpsRemote({
  name,
  env,
  run,
}: {
  name: string
  env: GhEnv
  run: RunFn
}): Promise<{ url: string; ownerRepo: string } | undefined> {
  const segments = name.split('/').filter(Boolean)
  const repo = segments[segments.length - 1]
  let owner = segments.length > 1 ? segments[segments.length - 2] : undefined
  if (!owner) {
    const login = await run({ cmd: 'gh', args: ['api', 'user', '--jq', '.login'], env })
    if (login.code !== 0) return undefined
    owner = login.stdout.trim() || undefined
  }
  if (!owner) return undefined
  return { url: `https://github.com/${owner}/${repo}.git`, ownerRepo: `${owner}/${repo}` }
}

// Pin `origin` to the HTTPS URL so `git push` authenticates via the global
// `gh auth git-credential` helper as the gh-authed owner — NOT via whatever SSH
// identity the host happens to have (see T-064). `set-url` fails when no origin
// exists yet, so fall back to `add`. Scoped to this repo; never touches global
// git/gh config.
async function pinOriginToHttps({
  name,
  directory,
  env,
  run,
}: {
  name: string
  directory: string
  env: GhEnv
  run: RunFn
}): Promise<ProvisionResult & { ownerRepo?: string }> {
  const remote = await resolveHttpsRemote({ name, env, run })
  if (!remote) return { ok: false, error: 'could not resolve the gh-authed owner for the HTTPS remote' }
  const setUrl = await run({ cmd: 'git', args: ['remote', 'set-url', 'origin', remote.url], cwd: directory })
  if (setUrl.code === 0) return { ok: true, ownerRepo: remote.ownerRepo }
  const add = await run({ cmd: 'git', args: ['remote', 'add', 'origin', remote.url], cwd: directory })
  return add.code === 0 ? { ok: true, ownerRepo: remote.ownerRepo } : { ok: false, error: cliError(add) }
}

// Ensure the repo exists, created from the local directory with `origin` wired
// to HTTPS (view-first for idempotency). `name` may be "owner/repo" or bare.
// origin is normalized to HTTPS whether or not we created the repo, so a resumed
// run with a stale SSH origin still pushes correctly (T-064).
export async function ensureRepo({
  name,
  directory,
  visibility,
  account,
  run = defaultRun,
}: {
  name: string
  directory: string
  visibility: RepoVisibility
  account?: string
  run?: RunFn
}): Promise<ProvisionResult & { created: boolean; ownerRepo?: string }> {
  const gh = await resolveGhEnv({ account, run })
  if (!gh.ok) return { ok: false, created: false, error: gh.error }
  const { env } = gh

  const view = await run({ cmd: 'gh', args: ['repo', 'view', name], cwd: directory, env })
  if (view.code === 0) {
    const pinned = await pinOriginToHttps({ name, directory, env, run })
    return pinned.ok
      ? { ok: true, created: false, ownerRepo: pinned.ownerRepo }
      : { ok: false, created: false, error: pinned.error }
  }

  const create = await run({
    cmd: 'gh',
    args: ['repo', 'create', name, `--${visibility}`, '--source', directory, '--remote', 'origin'],
    cwd: directory,
    env,
  })
  if (create.code !== 0) return { ok: false, created: false, error: cliError(create) }
  const pinned = await pinOriginToHttps({ name, directory, env, run })
  return pinned.ok
    ? { ok: true, created: true, ownerRepo: pinned.ownerRepo }
    : { ok: false, created: true, error: pinned.error }
}

/**
 * Commit the scaffolded tree and push it — but only if `ref` has no upstream yet
 * (so a resumed run that already pushed is a no-op). If the working tree has no
 * commit, one is created from everything in it first. The push is the network
 * call that must carry the chosen account's `GH_TOKEN` (T-097); the local git
 * commands don't need it, but passing it is harmless.
 */
export async function pushInitialCommit({
  directory,
  ref,
  account,
  run = defaultRun,
}: {
  directory: string
  ref: string
  account?: string
  run?: RunFn
}): Promise<ProvisionResult & { pushed: boolean }> {
  const gh = await resolveGhEnv({ account, run })
  if (!gh.ok) return { ok: false, pushed: false, error: gh.error }
  const { env } = gh

  // Already has an upstream → already pushed; nothing to do.
  const upstream = await run({ cmd: 'git', args: ['rev-parse', '--abbrev-ref', `${ref}@{upstream}`], cwd: directory })
  if (upstream.code === 0) return { ok: true, pushed: false }

  // No commit yet → stage and commit the scaffolded tree.
  const head = await run({ cmd: 'git', args: ['rev-parse', '--verify', 'HEAD'], cwd: directory })
  if (head.code !== 0) {
    const add = await run({ cmd: 'git', args: ['add', '-A'], cwd: directory })
    if (add.code !== 0) return { ok: false, pushed: false, error: cliError(add) }
    const commit = await run({ cmd: 'git', args: ['commit', '-m', 'Initial commit'], cwd: directory })
    if (commit.code !== 0) return { ok: false, pushed: false, error: cliError(commit) }
  }

  const push = await run({ cmd: 'git', args: ['push', '-u', 'origin', ref], cwd: directory, env })
  if (push.code !== 0) return { ok: false, pushed: false, error: cliError(push) }
  return { ok: true, pushed: true }
}

// --- Teardown. DESTRUCTIVE. Explicit user action only (T-059). ---

export async function deleteRepo({
  name,
  account,
  run = defaultRun,
}: {
  name: string
  account?: string
  run?: RunFn
}): Promise<ProvisionResult> {
  const gh = await resolveGhEnv({ account, run })
  if (!gh.ok) return { ok: false, error: gh.error }
  const result = await run({ cmd: 'gh', args: ['repo', 'delete', name, '--yes'], env: gh.env })
  return result.code === 0 ? { ok: true } : { ok: false, error: cliError(result) }
}
