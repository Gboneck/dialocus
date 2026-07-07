import { randomBytes } from 'node:crypto'
import { readFile, writeFile, mkdir, rm, cp, readdir, rename, access } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { SecretsStore } from '../secrets-store.js'
import { readSecretsStore, writeSecretsStore } from '../secrets-store.js'
import { run as defaultRun } from '../provisioning/cli.js'
import type { RunFn, ProvisionResult } from '../provisioning/cli.js'
import { ensureGcpProject, createServiceAccountKey, deleteGcpProject } from '../provisioning/gcloud.js'
import { ensureFirebaseProject, ensureHostingSite, deleteHostingSite } from '../provisioning/firebase.js'
import { ensureAtlasDbUser, composeMongoUri, deleteAtlasDbUser } from '../provisioning/atlas.js'
import { ensureRepo, pushInitialCommit, deleteRepo } from '../provisioning/github.js'
import { getDb } from '../db.js'
import { getConfig } from '../routes/global-config.js'
import { syncProject } from '../routes/sync.js'
import { scaffoldDeployFiles } from '../routes/deploy.js'
import { pushSecretsToGithub } from '../routes/secrets.js'
import type { ProjectDoc } from '../routes/deploy.js'

/**
 * The leaf side effects the bootstrap step handlers depend on. Every effect that
 * touches the filesystem, a CLI, the secrets store, or Mongo lives here behind a
 * named method so the sequencer stays a pure decision-maker. The default wiring
 * (`buildBootstrapEffects`) calls the real implementations and threads the run's
 * AbortSignal into every CLI; tests inject fakes (see bootstrap.test.ts).
 */
export interface BootstrapEffects {
  // --- local filesystem / git ---
  makeDirectory(dir: string): Promise<void>
  removeDirectory(dir: string): Promise<void>
  isGitRepo(dir: string): Promise<boolean>
  gitInit(dir: string): Promise<ProvisionResult>
  copySkeleton(args: { dir: string; projectName: string }): Promise<void>

  // --- reused route logic (T-002 sync, deploy scaffold, secrets push) ---
  syncDocs(args: { projectId: string }): Promise<boolean>
  scaffoldDeploy(args: { project: ProjectDoc }): Promise<{ ok: boolean; error?: string }>
  pushSecrets(args: { projectId: string; dir: string; githubAccount?: string }): Promise<{ ok: boolean; error?: string; pushed?: string[] }>

  // --- secrets store ---
  readSecretsStore(args: { projectId: string }): Promise<SecretsStore>
  writeSecretsStore(args: { projectId: string; store: SecretsStore }): Promise<void>

  // --- projects collection ---
  findProject(projectId: string): Promise<ProjectDoc | null>
  insertProject(project: Record<string, unknown>): Promise<void>
  // Record the portable `owner/repo` identity once the repo exists, so a fresh
  // machine can clone it without `gh api user` (T-071).
  setProjectGithubRepo(args: { projectId: string; githubRepo: string }): Promise<void>

  // --- provisioning primitives (T-058). `run` is omitted at the call site; the
  // default impl binds the signal-aware run. ---
  ensureGcpProject: typeof ensureGcpProject
  createServiceAccountKey: typeof createServiceAccountKey
  ensureFirebaseProject: typeof ensureFirebaseProject
  ensureHostingSite: typeof ensureHostingSite
  ensureAtlasDbUser: typeof ensureAtlasDbUser
  composeMongoUri: typeof composeMongoUri
  ensureRepo: typeof ensureRepo
  pushInitialCommit: typeof pushInitialCommit

  // --- teardown primitives (T-058) ---
  deleteGcpProject: typeof deleteGcpProject
  deleteHostingSite: typeof deleteHostingSite
  deleteAtlasDbUser: typeof deleteAtlasDbUser
  deleteRepo: typeof deleteRepo

  // --- misc ---
  generatePassword(): string
}

// Walk up to the dialocus repo root (holds templates/). Same depth as routes/.
function dialocusRoot(): string {
  return join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')
}

// Recursively copy a directory, substituting `__PROJECT_NAME__` in every file's
// contents. The skeleton's own maintainer readme (`CLAUDE.md`) is NOT copied, and
// `CLAUDE.project.md` lands as the project's baseline `CLAUDE.md` (which syncDocs
// then overwrites). Mirrors templates/skeleton/CLAUDE.md's contract.
async function copySkeletonTree({
  from,
  to,
  projectName,
}: {
  from: string
  to: string
  projectName: string
}): Promise<void> {
  await mkdir(to, { recursive: true })
  for (const entry of await readdir(from, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      await copySkeletonTree({ from: join(from, entry.name), to: join(to, entry.name), projectName })
      continue
    }
    if (entry.name === 'CLAUDE.md') continue // the template's own readme — not copied
    const destName = entry.name === 'CLAUDE.project.md' ? 'CLAUDE.md' : entry.name
    const contents = await readFile(join(from, entry.name), 'utf-8')
    await writeFile(join(to, destName), contents.split('__PROJECT_NAME__').join(projectName), 'utf-8')
  }
}

// Build the real effects for one run. `signal` is the run's AbortController signal
// — threaded into every CLI so aborting the run kills any in-flight child.
export function buildBootstrapEffects({ signal }: { signal?: AbortSignal } = {}): BootstrapEffects {
  const run: RunFn = (args) => defaultRun({ ...args, signal })

  return {
    async makeDirectory(dir) {
      await mkdir(dir, { recursive: true })
    },
    async removeDirectory(dir) {
      await rm(dir, { recursive: true, force: true })
    },
    async isGitRepo(dir) {
      try {
        await access(join(dir, '.git'))
        return true
      } catch {
        return false
      }
    },
    async gitInit(dir) {
      const result = await run({ cmd: 'git', args: ['init'], cwd: dir })
      return result.code === 0 ? { ok: true } : { ok: false, error: result.stderr.trim() || `git init exited ${result.code}` }
    },
    async copySkeleton({ dir, projectName }) {
      await copySkeletonTree({ from: join(dialocusRoot(), 'templates', 'skeleton'), to: dir, projectName })
    },

    async syncDocs({ projectId }) {
      return syncProject({ projectId, config: await getConfig() })
    },
    scaffoldDeploy: ({ project }) => scaffoldDeployFiles({ project }),
    pushSecrets: ({ projectId, dir, githubAccount }) => pushSecretsToGithub({ projectId, dir, githubAccount }),

    readSecretsStore,
    writeSecretsStore,

    async findProject(projectId) {
      return (await getDb().collection('projects').findOne({ id: projectId })) as ProjectDoc | null
    },
    async insertProject(project) {
      await getDb().collection('projects').insertOne(project)
    },
    async setProjectGithubRepo({ projectId, githubRepo }) {
      await getDb().collection('projects').updateOne({ id: projectId }, { $set: { githubRepo } })
    },

    ensureGcpProject: (a) => ensureGcpProject({ ...a, run }),
    createServiceAccountKey: (a) => createServiceAccountKey({ ...a, run }),
    ensureFirebaseProject: (a) => ensureFirebaseProject({ ...a, run }),
    ensureHostingSite: (a) => ensureHostingSite({ ...a, run }),
    ensureAtlasDbUser: (a) => ensureAtlasDbUser({ ...a, run }),
    composeMongoUri: (a) => composeMongoUri({ ...a, run }),
    ensureRepo: (a) => ensureRepo({ ...a, run }),
    pushInitialCommit: (a) => pushInitialCommit({ ...a, run }),

    deleteGcpProject: (a) => deleteGcpProject({ ...a, run }),
    deleteHostingSite: (a) => deleteHostingSite({ ...a, run }),
    deleteAtlasDbUser: (a) => deleteAtlasDbUser({ ...a, run }),
    deleteRepo: (a) => deleteRepo({ ...a, run }),

    // URL-safe high-entropy password for the Atlas db user. buildMongoUri
    // percent-encodes anyway, so any charset is safe; base64url keeps it tidy.
    generatePassword: () => randomBytes(24).toString('base64url'),
  }
}
