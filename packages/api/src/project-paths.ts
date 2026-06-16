import { isAbsolute, join, basename } from 'node:path'
import { getDb } from './db.js'
import { getConfig } from './routes/global-config.js'
// `slug` and `expandHome` are pure string helpers that already live in the
// bootstrap derivation module. We reuse them here (not duplicate) so the
// `<projectsRoot>/<slug>` convention has exactly one implementation, and
// `derive.ts` stays dependency-free and unit-testable.
import { slug, expandHome } from './bootstrap/derive.js'
import { readOriginOwnerRepo } from './git-ops.js'

export { slug, expandHome }

/**
 * Per-machine project path resolution.
 *
 * A project record stores a machine-independent `slug` (the folder name), never a
 * host-specific absolute path. Where that folder actually lives is resolved at
 * read time against THIS machine's projects root, so the same Atlas-backed record
 * resolves to `/Users/neal/workspace/<slug>` on the original Mac and to whatever
 * `DIALOCUS_PROJECTS_ROOT` points at on a laptop or Linux host.
 */

// The absolute projects root for the current host. The machine-local env override
// wins so a second device can use a different base without touching shared Atlas
// config; otherwise the global_config singleton's `projectsRoot` (with `~`
// expanded) is used. Throws if the result isn't absolute — same invariant the
// bootstrap derive route enforces, surfaced here instead of failing deep in an fs op.
export async function resolveProjectsRoot(): Promise<string> {
  const override = process.env.DIALOCUS_PROJECTS_ROOT
  const root = override ? expandHome(override) : expandHome((await getConfig()).projectsRoot)
  if (!isAbsolute(root)) {
    throw new Error(
      `Projects root "${root}" is not absolute — set DIALOCUS_PROJECTS_ROOT or projectsRoot in Global Settings to an absolute path`,
    )
  }
  return root
}

// Where this project lives on this machine: `<projectsRoot>/<slug>`. This is the
// single replacement for the old `project.workingDirectory ?? project.directory`
// read scattered across the routes. The param is intentionally loose so the
// untyped Mongo documents these routes hold can be passed without a cast; the
// slug is validated here (every record has one post-backfill / post-schema).
export async function resolveProjectDir({ project }: { project: Record<string, unknown> }): Promise<string> {
  const { slug } = project
  if (typeof slug !== 'string' || slug.length === 0) {
    throw new Error('Project record is missing a slug — cannot resolve its directory')
  }
  return join(await resolveProjectsRoot(), slug)
}

// One-time backfill for records created before `slug` was persisted. Done as a
// startup migration (not on-read, the global-config precedent) because every cwd
// read now depends on `slug` existing — backfilling once up front means no read
// site has to cope with a missing slug, and the reconciliation warning is logged
// exactly once per host rather than on every request.
export async function backfillProjectSlugs(): Promise<void> {
  const col = getDb().collection('projects')
  const missing = await col.find({ slug: { $exists: false } }).toArray()
  if (missing.length === 0) return

  const projectsRoot = await resolveProjectsRoot()
  for (const project of missing) {
    const directory = (project.directory as string | undefined) ?? ''
    const derivedSlug = directory ? basename(directory) : slug(project.name as string)
    await col.updateOne({ id: project.id }, { $set: { slug: derivedSlug } })

    // Reconciliation: a legacy checkout at a custom path (outside projectsRoot)
    // will no longer resolve to its real location. Don't silently break it — warn
    // greppably so the operator can move the dir or set DIALOCUS_PROJECTS_ROOT.
    const resolved = join(projectsRoot, derivedSlug)
    if (directory && directory !== resolved) {
      console.warn(
        `WARN: project ${project.id} (${project.name}) directory ${directory} does not match resolved ${resolved}; reconcile by moving the directory or setting DIALOCUS_PROJECTS_ROOT`,
      )
    }
  }
}

// One-time backfill for the portable repo identity (T-071). Pre-T-071 records have
// no `githubRepo`; recover it from the host's checkout `.git/config` so cloning to
// a second machine works. Runs after the slug backfill (it relies on slug-based
// `resolveProjectDir`). A record whose dir is absent on this host, or whose origin
// isn't a GitHub remote, is left unset and logged — it can be filled from the
// machine that does have the checkout.
export async function backfillProjectGithubRepos(): Promise<void> {
  const col = getDb().collection('projects')
  const missing = await col.find({ githubRepo: { $exists: false } }).toArray()
  if (missing.length === 0) return

  for (const project of missing) {
    let dir: string
    try {
      dir = await resolveProjectDir({ project })
    } catch {
      continue // no resolvable dir (handled/warned by the slug backfill)
    }
    const ownerRepo = await readOriginOwnerRepo({ dir })
    if (!ownerRepo) {
      console.warn(
        `WARN: project ${project.id} (${project.name}) has no githubRepo and no GitHub origin at ${dir}; record it from the machine that has the checkout`,
      )
      continue
    }
    await col.updateOne({ id: project.id }, { $set: { githubRepo: ownerRepo } })
  }
}
