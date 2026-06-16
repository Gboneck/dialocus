import { access, mkdir, readdir } from 'node:fs/promises'
import { dirname } from 'node:path'
import { run as defaultRun, cliError } from './provisioning/cli.js'
import type { RunFn } from './provisioning/cli.js'

/**
 * Clone / pull / status for making a project's code present on THIS machine
 * (T-071). The multi-device counterpart to per-machine path resolution (T-070):
 * a second host pointed at the shared Atlas DB has the project record but no
 * checkout, so it clones from the stored `owner/repo`; an existing checkout can
 * pull the latest.
 *
 * Repo *creation* stays in `provisioning/github.ts`; this module only moves code
 * onto the host. Like the provisioning primitives, every operation runs through
 * the never-throws `run` helper and returns `{ ok, error }` carrying git's own
 * stderr — so the UI can show the actionable message (diverged tree, auth, …)
 * instead of a stack trace.
 *
 * HTTPS only: clone/pull authenticate via the global `gh auth git-credential`
 * helper as the gh-authed owner, matching the push path pinned in T-064. We never
 * use SSH (the host's SSH identity is unrelated to the gh login).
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
  run = defaultRun,
}: {
  ownerRepo: string
  dir: string
  run?: RunFn
}): Promise<GitResult> {
  if (await isDirNonEmpty(dir)) {
    return { ok: false, error: `Refusing to clone: ${dir} already exists and is not empty` }
  }
  await mkdir(dirname(dir), { recursive: true })
  const url = `https://github.com/${ownerRepo}.git`
  const result = await run({ cmd: 'git', args: ['clone', url, dir] })
  return result.code === 0 ? { ok: true } : { ok: false, error: cliError(result) }
}

// Pull the latest with `--ff-only`. Non-destructive by contract: a diverged or
// dirty tree makes the pull *fail* and surfaces git's message — we never force,
// stash, or discard. The caller shows the stderr so the user resolves manually.
export async function pullProject({
  dir,
  run = defaultRun,
}: {
  dir: string
  run?: RunFn
}): Promise<GitResult> {
  const result = await run({ cmd: 'git', args: ['-C', dir, 'pull', '--ff-only'] })
  return result.code === 0 ? { ok: true } : { ok: false, error: cliError(result) }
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
