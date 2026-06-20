import { readdir, readFile } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { run as defaultRun, cliError, safeJsonParse } from './provisioning/cli.js'
import type { RunFn } from './provisioning/cli.js'

/**
 * Install a project's dependencies on THIS machine — the values-less counterpart
 * to git-ops.ts (which makes the *code* present) in the multi-device setup story
 * (T-078). A freshly-cloned checkout has no `node_modules`; this runs the repo's
 * package manager so the project can actually start.
 *
 * Two responsibilities the install must cover, both verified against the real
 * target repos:
 *  1. The repo-root install, which for a workspace monorepo (pnpm workspaces /
 *     npm `workspaces`) already covers every workspace package.
 *  2. Out-of-workspace subpackages — a nested `package.json` the workspace globs
 *     don't match (verified: lexome's `todo/manager/{server,client}`) needs its
 *     own install or it stays empty.
 *
 * Like the git/provisioning primitives, every install runs through the never-throws
 * `run` helper and the result lists each location with its own ok/error carrying the
 * tool's stderr — so the UI can show partial success (root ok, one subpackage failed)
 * instead of one opaque boolean. The package-manager detection and workspace-coverage
 * logic are pure functions (below) so they're unit-testable without running installs.
 */

export type PackageManager = 'pnpm' | 'yarn' | 'npm'

// One install attempt's outcome. `relDir` is the location's path relative to the
// repo root ('' = the root install itself); `dir` is the absolute path the install
// ran in. `error` is the tool's stderr on failure (never a stack trace).
export type InstallLocationResult = {
  relDir: string
  dir: string
  packageManager: PackageManager
  ok: boolean
  error?: string
}

// The aggregate: `ok` is true only when every location installed. `locations` always
// leads with the repo-root install, then any out-of-workspace subpackages.
export type InstallDepsResult = {
  ok: boolean
  locations: InstallLocationResult[]
}

// Pick the package manager for a dir from the lockfiles present in it. pnpm and
// yarn lockfiles are unambiguous; `package-lock.json` OR no lockfile at all both
// mean npm (`npm install` is the safe default, and it writes a lockfile itself).
export function detectPackageManager({ lockfiles }: { lockfiles: string[] }): PackageManager {
  if (lockfiles.includes('pnpm-lock.yaml')) return 'pnpm'
  if (lockfiles.includes('yarn.lock')) return 'yarn'
  return 'npm'
}

// The workspace package globs declared at the repo root: pnpm's
// `pnpm-workspace.yaml` `packages:` list, or the root `package.json` `workspaces`
// field (an array, or the `{ packages: [...] }` object form). Returns [] when the
// repo declares no workspace — meaning every nested package.json is its own install.
// pnpm's `!`-prefixed exclusion globs are preserved verbatim for the matcher below.
export function parseWorkspaceGlobs({
  pnpmWorkspaceYaml,
  rootPackageJson,
}: {
  pnpmWorkspaceYaml?: string
  rootPackageJson?: string
}): string[] {
  if (pnpmWorkspaceYaml !== undefined) {
    const globs = parsePnpmWorkspacePackages(pnpmWorkspaceYaml)
    if (globs.length > 0) return globs
  }
  if (rootPackageJson !== undefined) {
    const parsed = safeJsonParse(rootPackageJson)
    const workspaces = (parsed as { workspaces?: unknown })?.workspaces
    if (Array.isArray(workspaces)) return workspaces.filter((g): g is string => typeof g === 'string')
    const packages = (workspaces as { packages?: unknown })?.packages
    if (Array.isArray(packages)) return packages.filter((g): g is string => typeof g === 'string')
  }
  return []
}

// Is `relDir` (a POSIX path relative to the repo root, e.g. `packages/api`) covered
// by the repo's workspace globs? A covered dir is installed by the root install, so
// it needs no separate install; an uncovered dir (e.g. `todo/manager/server` under a
// `packages/*`-only workspace) does. `!`-prefixed globs exclude, matching pnpm.
export function isCoveredByWorkspace({ relDir, globs }: { relDir: string; globs: string[] }): boolean {
  const includes = globs.filter((g) => !g.startsWith('!'))
  const excludes = globs.filter((g) => g.startsWith('!')).map((g) => g.slice(1))
  const matchesAny = (list: string[]) => list.some((g) => globToRegExp(g).test(relDir))
  return matchesAny(includes) && !matchesAny(excludes)
}

// Install dependencies for the checkout at `dir`: the repo-root install first, then
// each out-of-workspace nested package.json with its own detected package manager.
// Never throws — a failing install becomes `{ ok: false, error }` for that location.
export async function installDeps({
  dir,
  run = defaultRun,
}: {
  dir: string
  run?: RunFn
}): Promise<InstallDepsResult> {
  const locations: InstallLocationResult[] = []

  // 1. Repo root. For a workspace monorepo this covers every workspace package.
  locations.push(await installAt({ root: dir, packageDir: dir, run }))

  // 2. Out-of-workspace subpackages: nested package.json dirs the workspace globs
  //    don't match. A repo with no workspace config has globs=[], so EVERY nested
  //    package.json is uncovered and gets its own install.
  const globs = parseWorkspaceGlobs({
    pnpmWorkspaceYaml: await readFileOrUndefined(join(dir, 'pnpm-workspace.yaml')),
    rootPackageJson: await readFileOrUndefined(join(dir, 'package.json')),
  })
  const nested = await discoverPackageJsonDirs({ root: dir })
  for (const relDir of nested) {
    if (isCoveredByWorkspace({ relDir, globs })) continue
    locations.push(await installAt({ root: dir, packageDir: join(dir, relDir), run }))
  }

  return { ok: locations.every((l) => l.ok), locations }
}

// --- internals ---

// Run the detected package manager's `install` in one package dir.
async function installAt({
  root,
  packageDir,
  run,
}: {
  root: string
  packageDir: string
  run: RunFn
}): Promise<InstallLocationResult> {
  const packageManager = detectPackageManager({ lockfiles: await listLockfiles(packageDir) })
  const result = await run({ cmd: packageManager, args: ['install'], cwd: packageDir })
  const relDir = toPosix(relative(root, packageDir))
  return {
    relDir,
    dir: packageDir,
    packageManager,
    ok: result.code === 0,
    error: result.code === 0 ? undefined : cliError(result),
  }
}

// The lockfile names present in a dir (just the three we detect on).
async function listLockfiles(dir: string): Promise<string[]> {
  const lockNames = ['pnpm-lock.yaml', 'yarn.lock', 'package-lock.json']
  const entries = await readdir(dir).catch(() => [] as string[])
  return lockNames.filter((name) => entries.includes(name))
}

// Walk `root` for every dir containing a `package.json`, as POSIX paths relative to
// `root`, EXCLUDING the root itself and anything under `node_modules`/`.git`. This is
// the candidate set for out-of-workspace installs; coverage filtering happens above.
async function discoverPackageJsonDirs({ root }: { root: string }): Promise<string[]> {
  const found: string[] = []
  const walk = async (current: string): Promise<void> => {
    const entries = await readdir(current, { withFileTypes: true }).catch(() => [])
    if (current !== root && entries.some((e) => e.isFile() && e.name === 'package.json')) {
      found.push(toPosix(relative(root, current)))
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (entry.name === 'node_modules' || entry.name === '.git') continue
      await walk(join(current, entry.name))
    }
  }
  await walk(root)
  return found
}

// pnpm-workspace.yaml is a tiny, fixed-shape file (`packages:` then `- 'glob'`
// list); parse just that block by hand rather than add a YAML dependency. Stops at
// the next top-level key so a later `catalog:`/`onlyBuiltDependencies:` block is
// ignored. Strips surrounding quotes from each glob.
function parsePnpmWorkspacePackages(yaml: string): string[] {
  const lines = yaml.split('\n')
  const start = lines.findIndex((l) => l.replace(/\s+$/, '') === 'packages:')
  if (start === -1) return []
  const globs: string[] = []
  for (const line of lines.slice(start + 1)) {
    const item = line.match(/^\s+-\s+(.*)$/)
    if (item) {
      globs.push(item[1].trim().replace(/^['"]|['"]$/g, ''))
      continue
    }
    // A non-indented, non-list line ends the `packages:` block.
    if (line.trim() !== '' && !/^\s/.test(line)) break
  }
  return globs
}

// Convert a workspace glob to an anchored RegExp. `**` spans path separators; a
// single `*` matches within one segment (so `packages/*` matches `packages/api`
// but not `packages/api/client`). Everything else is escaped literally.
function globToRegExp(glob: string): RegExp {
  const trimmed = glob.replace(/\/+$/, '')
  let pattern = ''
  for (let i = 0; i < trimmed.length; i++) {
    const char = trimmed[i]
    if (char === '*') {
      if (trimmed[i + 1] === '*') {
        pattern += '.*'
        i++
      } else {
        pattern += '[^/]*'
      }
    } else if ('.+?^${}()|[]\\'.includes(char)) {
      pattern += '\\' + char
    } else {
      pattern += char
    }
  }
  return new RegExp(`^${pattern}$`)
}

function toPosix(path: string): string {
  return sep === '/' ? path : path.split(sep).join('/')
}

async function readFileOrUndefined(path: string): Promise<string | undefined> {
  return readFile(path, 'utf8').catch(() => undefined)
}
