import type { FastifyInstance } from 'fastify'
import { v4 as uuid } from 'uuid'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { DeploymentSchema } from '@dialocus/shared'
import type { Deployment, DeployStatus } from '@dialocus/shared'
import { getDb } from '../db.js'
import { resolveProjectDir } from '../project-paths.js'
import { run as defaultRun } from '../provisioning/cli.js'
import type { RunFn } from '../provisioning/cli.js'
import { resolveGhEnv } from '../provisioning/github.js'
import type { GhEnv } from '../provisioning/github.js'

// Walk up from this file to the dialocus repo root (holds templates/deploy/).
// Mirrors secrets.ts / server.ts — root is 4 levels up from routes/.
function dialocusRoot(): string {
  return join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')
}

export type ProjectDoc = {
  id: string
  slug: string
  directory?: string
  githubRepo?: string
  githubAccount?: string
  gcpProject?: string
  region?: string
  apiServiceName?: string
  firebaseProject?: string
  hostingSite?: string
  deployWorkflow?: string
  deployRef?: string
}

async function getProject(id: string): Promise<ProjectDoc | null> {
  return (await getDb().collection('projects').findOne({ id })) as ProjectDoc | null
}

function projectDir(project: ProjectDoc): Promise<string> {
  return resolveProjectDir({ project })
}

// The five manifest params, mapped to the placeholder tokens the templates use.
// Missing any of these means we can't scaffold or deploy.
function deployTokens(project: ProjectDoc): Record<string, string | undefined> {
  return {
    __GCP_PROJECT__: project.gcpProject,
    __REGION__: project.region,
    __API_SERVICE__: project.apiServiceName,
    __FIREBASE_PROJECT__: project.firebaseProject,
    __HOSTING_SITE__: project.hostingSite,
  }
}

function missingParams(project: ProjectDoc): string[] {
  const labels: Record<string, string> = {
    __GCP_PROJECT__: 'gcpProject',
    __REGION__: 'region',
    __API_SERVICE__: 'apiServiceName',
    __FIREBASE_PROJECT__: 'firebaseProject',
    __HOSTING_SITE__: 'hostingSite',
  }
  const tokens = deployTokens(project)
  return Object.keys(tokens).filter((t) => !tokens[t]).map((t) => labels[t])
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// `gh workflow run` does NOT return the dispatched run's id. Recover it by
// polling the run list for a workflow_dispatch run created at/after the moment
// we triggered (a small buffer absorbs clock skew between host and GitHub).
async function captureWorkflowRun({
  cwd,
  workflow,
  ref,
  triggeredAtMs,
  ghEnv,
  run,
}: {
  cwd: string
  workflow: string
  ref: string
  triggeredAtMs: number
  ghEnv: GhEnv
  run: RunFn
}): Promise<{ workflowRunId: number; runUrl: string; headSha: string } | null> {
  const RunListSchema = z.array(
    z.object({
      databaseId: z.number(),
      headSha: z.string(),
      createdAt: z.string(),
      url: z.string(),
      status: z.string().nullable(),
    }),
  )
  const since = triggeredAtMs - 10_000
  for (let attempt = 0; attempt < 6; attempt++) {
    await sleep(attempt === 0 ? 1500 : 2000)
    const result = await run({
      cmd: 'gh',
      args: [
        'run', 'list',
        '--workflow', workflow,
        '--branch', ref,
        '--event', 'workflow_dispatch',
        '--limit', '5',
        '--json', 'databaseId,headSha,createdAt,url,status',
      ],
      cwd,
      env: ghEnv,
    })
    if (result.code !== 0) continue
    const runs = RunListSchema.safeParse(JSON.parse(result.stdout || '[]'))
    if (!runs.success) continue
    const match = runs.data
      .filter((r) => new Date(r.createdAt).getTime() >= since)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime())[0]
    if (match) return { workflowRunId: match.databaseId, runUrl: match.url, headSha: match.headSha }
  }
  return null
}

// Map a `gh run view` result onto our deploy state machine. In-flight GitHub
// status (queued/in_progress) passes through; a completed run resolves to its
// conclusion bucket.
function mapRunState({
  status,
  conclusion,
}: {
  status: string
  conclusion: string | null
}): { status: DeployStatus; conclusion: string | null } {
  if (status !== 'completed') {
    return { status: status === 'in_progress' ? 'in_progress' : 'queued', conclusion: null }
  }
  const resolved: DeployStatus =
    conclusion === 'success' ? 'success' : conclusion === 'cancelled' ? 'cancelled' : 'failed'
  return { status: resolved, conclusion }
}

// Scaffold the canonical deploy files into the project, substituting the
// project's params into the template placeholders. Same "dialocus owns the
// canonical file, copies it in at runtime" pattern as run-tickets.sh. Exported so
// the bootstrap runner (T-059) drives the same scaffold its `scaffoldDeploy` step
// needs. Never throws — config/template problems come back as `{ ok: false }`
// with an HTTP `status` so the route can pick the right code.
export async function scaffoldDeployFiles({
  project,
}: {
  project: ProjectDoc
}): Promise<{ ok: true; wrote: string[] } | { ok: false; status: 400 | 500; error: string }> {
  const missing = missingParams(project)
  if (missing.length > 0) {
    return { ok: false, status: 400, error: `Deploy config incomplete: ${missing.join(', ')}` }
  }

  const dir = await projectDir(project)
  const templatesDir = join(dialocusRoot(), 'templates', 'deploy')
  const tokens = deployTokens(project) as Record<string, string>
  const substitute = (text: string) =>
    Object.keys(tokens).reduce((acc, token) => acc.split(token).join(tokens[token]), text)

  let deployYml: string
  let firebaseJson: string
  let manifest: string
  try {
    deployYml = await readFile(join(templatesDir, 'deploy.yml'), 'utf-8')
    firebaseJson = await readFile(join(templatesDir, 'firebase.json'), 'utf-8')
    manifest = await readFile(join(templatesDir, 'deploy-manifest.json'), 'utf-8')
  } catch {
    return { ok: false, status: 500, error: 'Dialocus deploy templates not found' }
  }

  await mkdir(join(dir, '.github', 'workflows'), { recursive: true })
  await mkdir(join(dir, '.dialocus'), { recursive: true })
  await writeFile(join(dir, '.github', 'workflows', 'deploy.yml'), substitute(deployYml), 'utf-8')
  await writeFile(join(dir, 'firebase.json'), substitute(firebaseJson), 'utf-8')
  // The manifest has no placeholders — it's the secrets/params contract, copied verbatim.
  await writeFile(join(dir, '.dialocus', 'deploy-manifest.json'), manifest, 'utf-8')

  return { ok: true, wrote: ['.github/workflows/deploy.yml', 'firebase.json', '.dialocus/deploy-manifest.json'] }
}

// `run` is injectable for tests (a fake asserts which env each gh call gets);
// production always uses the shared never-throws runner.
export function registerDeployRoutes({ app, run = defaultRun }: { app: FastifyInstance; run?: RunFn }): void {
  app.post('/api/projects/:id/deploy/scaffold', async (req, reply) => {
    const { id } = req.params as { id: string }
    const project = await getProject(id)
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const result = await scaffoldDeployFiles({ project })
    if (!result.ok) return reply.code(result.status).send({ error: result.error })
    return { wrote: result.wrote }
  })

  // Trigger a deploy: dispatch the GitHub Actions workflow and record what's
  // being deployed. Dialocus only triggers — GitHub Actions does the work.
  app.post('/api/projects/:id/deploy', async (req, reply) => {
    const { id } = req.params as { id: string }
    const project = await getProject(id)
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const missing = missingParams(project)
    if (missing.length > 0) {
      return reply.code(400).send({ error: `Deploy config incomplete: ${missing.join(', ')}` })
    }

    // Every gh call in this request runs as the project's linked GitHub account
    // (T-100) — resolved once, before anything is dispatched. Absent account →
    // empty env → the host's active login, exactly as before.
    const gh = await resolveGhEnv({ account: project.githubAccount, run })
    if (!gh.ok) return reply.code(400).send({ error: gh.error })

    const dir = await projectDir(project)
    const workflow = project.deployWorkflow || 'deploy.yml'
    const ref = project.deployRef || 'main'

    // Resolve the local SHA of the ref. Also validates we're in a git repo with
    // a resolvable ref before we attempt to dispatch.
    const revParse = await run({ cmd: 'git', args: ['rev-parse', ref], cwd: dir })
    if (revParse.code !== 0) {
      return reply.code(400).send({ error: revParse.stderr.trim() || `Could not resolve ref ${ref}` })
    }
    let sha = revParse.stdout.trim()

    const triggeredAtMs = Date.now()
    const dispatch = await run({ cmd: 'gh', args: ['workflow', 'run', workflow, '--ref', ref], cwd: dir, env: gh.env })
    if (dispatch.code !== 0) {
      return reply.code(400).send({ error: dispatch.stderr.trim() || `gh exited with code ${dispatch.code}` })
    }

    const captured = await captureWorkflowRun({ cwd: dir, workflow, ref, triggeredAtMs, ghEnv: gh.env, run })
    if (captured?.headSha) sha = captured.headSha

    const deployment: Deployment = DeploymentSchema.parse({
      id: uuid(),
      projectId: id,
      sha,
      ref,
      triggeredAt: new Date(triggeredAtMs).toISOString(),
      workflowRunId: captured?.workflowRunId ?? null,
      runUrl: captured?.runUrl ?? null,
      status: 'queued',
      conclusion: null,
    })
    await getDb().collection('deployments').insertOne({ ...deployment })

    return deployment
  })

  // Deploy history, latest first. Lazily refreshes any non-terminal record from
  // `gh run view` before returning — no background worker, state trails by one read.
  app.get('/api/projects/:id/deployments', async (req, reply) => {
    const { id } = req.params as { id: string }
    const project = await getProject(id)
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const dir = await projectDir(project)
    const col = getDb().collection('deployments')
    const records = (await col.find({ projectId: id }).sort({ triggeredAt: -1 }).toArray()).map(
      ({ _id, ...d }) => d as unknown as Deployment,
    )

    const RunViewSchema = z.object({
      status: z.string(),
      conclusion: z.string().nullable(),
      url: z.string(),
    })
    const nonTerminal: DeployStatus[] = ['queued', 'in_progress']

    // Refreshing hits gh, so it must run as the linked account (T-100). Only
    // resolve the token when a refresh is actually due — a fully-terminal
    // history stays readable even if the linked login isn't authed here.
    const needsRefresh = records.some((r) => nonTerminal.includes(r.status) && r.workflowRunId != null)
    if (!needsRefresh) return records
    const gh = await resolveGhEnv({ account: project.githubAccount, run })
    if (!gh.ok) return reply.code(400).send({ error: gh.error })

    for (const record of records) {
      if (!nonTerminal.includes(record.status) || record.workflowRunId == null) continue
      const result = await run({
        cmd: 'gh',
        args: ['run', 'view', String(record.workflowRunId), '--json', 'status,conclusion,url'],
        cwd: dir,
        env: gh.env,
      })
      if (result.code !== 0) continue
      const view = RunViewSchema.safeParse(JSON.parse(result.stdout || '{}'))
      if (!view.success) continue

      const mapped = mapRunState({ status: view.data.status, conclusion: view.data.conclusion })
      if (mapped.status !== record.status || mapped.conclusion !== record.conclusion) {
        record.status = mapped.status
        record.conclusion = mapped.conclusion
        record.runUrl = record.runUrl ?? view.data.url
        await col.updateOne(
          { id: record.id },
          { $set: { status: record.status, conclusion: record.conclusion, runUrl: record.runUrl } },
        )
      }
    }

    return records
  })
}
