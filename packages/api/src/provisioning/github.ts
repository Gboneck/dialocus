import { run as defaultRun, cliError } from './cli.js'
import type { RunFn, ProvisionResult } from './cli.js'

/**
 * GitHub provisioning primitives (`gh` / `git`). Idempotent and never-throws.
 *
 * NOTE: pushing secrets to GitHub Actions is NOT here — it reuses the existing
 * `POST /api/projects/:id/secrets/push-github` path (`gh secret set`). This
 * module only creates the repo and lands the initial commit.
 */

export type RepoVisibility = 'private' | 'public'

// Ensure the repo exists, created from the local directory with `origin` wired
// (view-first for idempotency). `name` may be "owner/repo" or bare.
export async function ensureRepo({
  name,
  directory,
  visibility,
  run = defaultRun,
}: {
  name: string
  directory: string
  visibility: RepoVisibility
  run?: RunFn
}): Promise<ProvisionResult & { created: boolean }> {
  const view = await run({ cmd: 'gh', args: ['repo', 'view', name], cwd: directory })
  if (view.code === 0) return { ok: true, created: false }

  const create = await run({
    cmd: 'gh',
    args: ['repo', 'create', name, `--${visibility}`, '--source', directory, '--remote', 'origin'],
    cwd: directory,
  })
  if (create.code !== 0) return { ok: false, created: false, error: cliError(create) }
  return { ok: true, created: true }
}

/**
 * Commit the scaffolded tree and push it — but only if `ref` has no upstream yet
 * (so a resumed run that already pushed is a no-op). If the working tree has no
 * commit, one is created from everything in it first.
 */
export async function pushInitialCommit({
  directory,
  ref,
  run = defaultRun,
}: {
  directory: string
  ref: string
  run?: RunFn
}): Promise<ProvisionResult & { pushed: boolean }> {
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

  const push = await run({ cmd: 'git', args: ['push', '-u', 'origin', ref], cwd: directory })
  if (push.code !== 0) return { ok: false, pushed: false, error: cliError(push) }
  return { ok: true, pushed: true }
}

// --- Teardown. DESTRUCTIVE. Explicit user action only (T-059). ---

export async function deleteRepo({
  name,
  run = defaultRun,
}: {
  name: string
  run?: RunFn
}): Promise<ProvisionResult> {
  const result = await run({ cmd: 'gh', args: ['repo', 'delete', name, '--yes'] })
  return result.code === 0 ? { ok: true } : { ok: false, error: cliError(result) }
}
