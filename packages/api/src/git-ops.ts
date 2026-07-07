import { access, mkdir, readdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { run as defaultRun, cliError } from './provisioning/cli.js'
import type { RunFn } from './provisioning/cli.js'
import { resolveGhEnv } from './provisioning/github.js'

/**
 * Clone / pull / status for making a project's code present on THIS machine
 * (T-071), plus the everyday commit / push / diff that ships local changes back
 * (T-087). The multi-device counterpart to per-machine path resolution (T-070):
 * a second host pointed at the shared Atlas DB has the project record but no
 * checkout, so it clones from the stored `owner/repo`; an existing checkout can
 * pull the latest, view its uncommitted diff, and commit & push.
 *
 * Repo *creation* stays in `provisioning/github.ts`; this module moves code onto
 * the host AND back off it (commit & push) — but never creates a repo. Like the
 * provisioning primitives, every operation runs through the never-throws `run`
 * helper and returns `{ ok, error }` carrying git's own stderr — so the UI can
 * show the actionable message (diverged tree, auth, rejected push, …) instead of
 * a stack trace.
 *
 * HTTPS only: clone/pull authenticate via the global `gh auth git-credential`
 * helper as the gh-authed owner, matching the push path pinned in T-064. We never
 * use SSH (the host's SSH identity is unrelated to the gh login).
 *
 * Identity (T-100): every network op (clone / pull / push) takes an optional
 * `githubAccount` — the project's linked gh login. When set, that login's token
 * is resolved (`resolveGhEnv`) and passed as `GH_TOKEN` to the git call;
 * `gh auth git-credential` resolves env tokens ahead of the keyring, so the op
 * runs as the linked account. Absent → the host's active gh login (today's
 * behavior). A token-resolution failure returns `{ ok: false, error }` naming
 * the login — the network call is never attempted. Local-only ops (status,
 * diff) take no identity. The T-064 HTTPS-origin invariant is unchanged.
 *
 * Precondition: `gh` must be authenticated on this host. A clone/pull against a
 * private repo with no `gh` auth fails with git's auth error, which is surfaced.
 */

export type GitResult = { ok: boolean; error?: string }

export type ProjectGitStatus = {
  exists: boolean
  isRepo: boolean
  branch?: string
  dirty?: boolean
  ahead?: number
  behind?: number
}

// Parse a GitHub remote URL down to `owner/repo`, accepting both the HTTPS
// (`https://github.com/owner/repo.git`) and SSH (`git@github.com:owner/repo.git`)
// forms. Returns undefined for anything that isn't a recognizable GitHub remote.
export function parseOwnerRepo(remoteUrl: string): string | undefined {
  const url = remoteUrl.trim().replace(/\.git$/, '')
  const https = url.match(/^https:\/\/github\.com\/([^/]+)\/([^/]+)$/)
  if (https) return `${https[1]}/${https[2]}`
  const ssh = url.match(/^git@github\.com:([^/]+)\/([^/]+)$/)
  if (ssh) return `${ssh[1]}/${ssh[2]}`
  return undefined
}

// Does `dir` exist AND contain at least one entry? A missing dir is empty. This
// is the guard for clone (git refuses a non-empty target; an empty/absent dir is
// fine) and the 409 the clone route returns.
export async function isDirNonEmpty(dir: string): Promise<boolean> {
  try {
    return (await readdir(dir)).length > 0
  } catch {
    return false
  }
}

// Read `origin` from an existing checkout and parse it to `owner/repo`. Used by
// the startup backfill to recover the repo identity from `.git/config`. Returns
// undefined if the dir isn't a repo, has no origin, or origin isn't a GitHub URL.
export async function readOriginOwnerRepo({
  dir,
  run = defaultRun,
}: {
  dir: string
  run?: RunFn
}): Promise<string | undefined> {
  const result = await run({ cmd: 'git', args: ['-C', dir, 'remote', 'get-url', 'origin'] })
  if (result.code !== 0) return undefined
  return parseOwnerRepo(result.stdout)
}

// Clone `https://github.com/<ownerRepo>.git` into `dir`. Creates the projects root
// (the parent of `dir`) if missing. Refuses if `dir` already has contents so an
// existing checkout is never clobbered.
export async function cloneProject({
  ownerRepo,
  dir,
  githubAccount,
  run = defaultRun,
}: {
  ownerRepo: string
  dir: string
  githubAccount?: string
  run?: RunFn
}): Promise<GitResult> {
  const gh = await resolveGhEnv({ account: githubAccount, run })
  if (!gh.ok) return { ok: false, error: gh.error }
  if (await isDirNonEmpty(dir)) {
    return { ok: false, error: `Refusing to clone: ${dir} already exists and is not empty` }
  }
  await mkdir(dirname(dir), { recursive: true })
  const url = `https://github.com/${ownerRepo}.git`
  const result = await run({ cmd: 'git', args: ['clone', url, dir], env: gh.env })
  return result.code === 0 ? { ok: true } : { ok: false, error: cliError(result) }
}

// Pull the latest with `--ff-only`. Non-destructive by contract: a diverged or
// dirty tree makes the pull *fail* and surfaces git's message — we never force,
// stash, or discard. The caller shows the stderr so the user resolves manually.
export async function pullProject({
  dir,
  githubAccount,
  run = defaultRun,
}: {
  dir: string
  githubAccount?: string
  run?: RunFn
}): Promise<GitResult> {
  const gh = await resolveGhEnv({ account: githubAccount, run })
  if (!gh.ok) return { ok: false, error: gh.error }
  const result = await run({ cmd: 'git', args: ['-C', dir, 'pull', '--ff-only'], env: gh.env })
  return result.code === 0 ? { ok: true } : { ok: false, error: cliError(result) }
}

// The uncommitted working-tree diff for the Git tab's diff viewer (T-087).
// `diff` is the unified diff of tracked changes (staged + unstaged) against the
// last commit; `untracked` is the list of new files git isn't tracking yet.
// NOTE: untracked file *content* is intentionally NOT included — we only list
// their paths, keeping this op a pure read with no index mutation.
export type ProjectDiff = { diff: string; untracked: string[] }

// Read the uncommitted working-tree diff without touching the index. Tracked
// changes come from `git diff HEAD`; on a fresh repo with no commits that exits
// non-zero (no HEAD to diff against) — treated as an empty diff, not an error.
// Untracked files are surfaced as a path list (see ProjectDiff's note).
export async function getProjectDiff({
  dir,
  run = defaultRun,
}: {
  dir: string
  run?: RunFn
}): Promise<ProjectDiff> {
  const tracked = await run({ cmd: 'git', args: ['-C', dir, 'diff', 'HEAD'] })
  const diff = tracked.code === 0 ? tracked.stdout : ''

  const others = await run({ cmd: 'git', args: ['-C', dir, 'ls-files', '--others', '--exclude-standard'] })
  const untracked = others.code === 0
    ? others.stdout.split('\n').map((line) => line.trim()).filter(Boolean)
    : []

  return { diff, untracked }
}

// Result of a commit-then-push (T-087). `committed`/`pushed` report partial
// outcomes independently — "commit succeeded but push was rejected" (remote moved
// ahead) is a real, actionable state the UI must distinguish, so it's not folded
// into a single `ok`. On any failure `error` carries git's own stderr verbatim.
export type CommitPushResult = { ok: boolean; committed: boolean; pushed: boolean; error?: string }

// Stage everything (`git add -A`), commit with `message`, and push the current
// branch (creating its upstream with `-u origin HEAD` if none is set). Never
// throws — each git failure surfaces its stderr:
//   - the linked account's token can't be resolved → `committed: false`, the
//     working tree untouched (fail before staging, so a retry after re-auth
//     lands one clean commit).
//   - commit fails (nothing to commit, or no identity → "tell me who you are")
//     → `committed: false`, no push attempted. Identity is NOT auto-configured.
//   - push fails (e.g. non-fast-forward) → `committed: true, pushed: false`.
export async function commitAndPush({
  dir,
  message,
  githubAccount,
  run = defaultRun,
}: {
  dir: string
  message: string
  githubAccount?: string
  run?: RunFn
}): Promise<CommitPushResult> {
  const gh = await resolveGhEnv({ account: githubAccount, run })
  if (!gh.ok) return { ok: false, committed: false, pushed: false, error: gh.error }

  await run({ cmd: 'git', args: ['-C', dir, 'add', '-A'] })

  const commit = await run({ cmd: 'git', args: ['-C', dir, 'commit', '-m', message] })
  if (commit.code !== 0) return { ok: false, committed: false, pushed: false, error: cliError(commit) }

  // Has the current branch an upstream? If not, push and set it in one go.
  const upstream = await run({ cmd: 'git', args: ['-C', dir, 'rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}'] })
  const push = upstream.code === 0
    ? await run({ cmd: 'git', args: ['-C', dir, 'push'], env: gh.env })
    : await run({ cmd: 'git', args: ['-C', dir, 'push', '-u', 'origin', 'HEAD'], env: gh.env })
  if (push.code !== 0) return { ok: false, committed: true, pushed: false, error: cliError(push) }

  return { ok: true, committed: true, pushed: true }
}

// Cheap status that drives the "This machine" UI: does the dir exist, is it a
// repo, what branch, any uncommitted changes, and ahead/behind its upstream. Each
// sub-check tolerates absence (missing dir → not exists; no upstream → counts
// left undefined) so it never throws.
export async function getProjectGitStatus({
  dir,
  run = defaultRun,
}: {
  dir: string
  run?: RunFn
}): Promise<ProjectGitStatus> {
  try {
    await access(dir)
  } catch {
    return { exists: false, isRepo: false }
  }

  const insideWorkTree = await run({ cmd: 'git', args: ['-C', dir, 'rev-parse', '--is-inside-work-tree'] })
  if (insideWorkTree.code !== 0 || insideWorkTree.stdout.trim() !== 'true') {
    return { exists: true, isRepo: false }
  }

  const branchResult = await run({ cmd: 'git', args: ['-C', dir, 'rev-parse', '--abbrev-ref', 'HEAD'] })
  const branch = branchResult.code === 0 ? branchResult.stdout.trim() : undefined

  const statusResult = await run({ cmd: 'git', args: ['-C', dir, 'status', '--porcelain'] })
  const dirty = statusResult.code === 0 ? statusResult.stdout.trim().length > 0 : undefined

  // `--left-right --count A...HEAD` prints "<behind>\t<ahead>" (left = upstream-only
  // commits = behind, right = HEAD-only = ahead). Non-zero exit means no upstream
  // configured → leave both undefined.
  const counts = await run({ cmd: 'git', args: ['-C', dir, 'rev-list', '--left-right', '--count', '@{upstream}...HEAD'] })
  let ahead: number | undefined
  let behind: number | undefined
  if (counts.code === 0) {
    const [behindStr, aheadStr] = counts.stdout.trim().split(/\s+/)
    behind = Number(behindStr)
    ahead = Number(aheadStr)
  }

  return { exists: true, isRepo: true, branch, dirty, ahead, behind }
}
