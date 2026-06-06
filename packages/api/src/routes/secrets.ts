import type { FastifyInstance } from 'fastify'
import { spawn } from 'child_process'
import { readFile, writeFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { DeployManifestSchema } from '@dialocus/shared'
import type { DeployManifest } from '@dialocus/shared'
import { getDb } from '../db.js'
import { readSecretsStore, writeSecretsStore } from '../secrets-store.js'

// Walk up from this file to the dialocus repo root (holds templates/deploy/).
function dialocusRoot(): string {
  // This file: packages/api/src/routes/secrets.ts → root is 4 levels up
  return join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')
}

async function getProjectDir(id: string): Promise<string | null> {
  const project = await getDb().collection('projects').findOne({ id })
  if (!project) return null
  return (project.workingDirectory ?? project.directory) as string
}

// The deploy manifest names the secrets a project needs. Prefer the project's
// scaffolded copy; fall back to dialocus's canonical template.
async function readDeployManifest({ projectDir }: { projectDir: string }): Promise<DeployManifest | null> {
  const candidates = [
    join(projectDir, '.dialocus', 'deploy-manifest.json'),
    join(dialocusRoot(), 'templates', 'deploy', 'deploy-manifest.json'),
  ]
  for (const path of candidates) {
    try {
      const raw = await readFile(path, 'utf-8')
      return DeployManifestSchema.parse(JSON.parse(raw))
    } catch {
      // Missing or invalid — try the next candidate.
    }
  }
  return null
}

// Run gh in the project dir. gh resolves the repo from the git remote and uses
// the host's auth. Value is passed via stdin (`--body-file -`) so it never lands
// in argv. Never rejects — failures come back as { code, stderr }.
function runGh({
  args,
  cwd,
  input,
}: {
  args: string[]
  cwd: string
  input?: string
}): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn('gh', args, { cwd })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (d) => { stdout += d.toString() })
    child.stderr.on('data', (d) => { stderr += d.toString() })
    child.on('error', (err) => resolve({ code: -1, stdout, stderr: stderr || err.message }))
    child.on('close', (code) => resolve({ code: code ?? -1, stdout, stderr }))
    if (input !== undefined) child.stdin.write(input)
    child.stdin.end()
  })
}

export function registerSecretsRoutes({ app }: { app: FastifyInstance }): void {
  // List tracked secret KEYS + metadata + the manifest's required/optional
  // names. Never returns values — use GET :key to reveal a single one.
  app.get('/api/projects/:id/secrets', async (req, reply) => {
    const { id } = req.params as { id: string }
    const dir = await getProjectDir(id)
    if (!dir) return reply.code(404).send({ error: 'Project not found' })

    const store = await readSecretsStore({ projectId: id })
    const manifest = await readDeployManifest({ projectDir: dir })
    const keys = Object.keys(store.env)
    const required = manifest?.secrets.filter((s) => s.required).map((s) => s.name) ?? []
    const optional = manifest?.secrets.filter((s) => !s.required).map((s) => s.name) ?? []

    return {
      keys,
      meta: store.meta,
      required,
      optional,
      missingRequired: required.filter((name) => !keys.includes(name)),
    }
  })

  // Reveal a single value, behind an explicit per-key request.
  app.get('/api/projects/:id/secrets/:key', async (req, reply) => {
    const { id, key } = req.params as { id: string; key: string }
    const dir = await getProjectDir(id)
    if (!dir) return reply.code(404).send({ error: 'Project not found' })

    const store = await readSecretsStore({ projectId: id })
    if (!(key in store.env)) return reply.code(404).send({ error: 'Secret not found' })
    return { key, value: store.env[key] }
  })

  // Patch the env map: `set` upserts keys/values, `remove` deletes keys. A
  // patch (not a full-map replace) is what keeps the masked editor honest — it
  // only knows the values the user revealed or typed, so it can't safely resend
  // the whole map without clobbering untouched secrets.
  app.put('/api/projects/:id/secrets', async (req, reply) => {
    const { id } = req.params as { id: string }
    const dir = await getProjectDir(id)
    if (!dir) return reply.code(404).send({ error: 'Project not found' })

    const { set, remove } = z
      .object({ set: z.record(z.string()).optional(), remove: z.array(z.string()).optional() })
      .parse(req.body ?? {})

    const store = await readSecretsStore({ projectId: id })
    const env = { ...store.env, ...(set ?? {}) }
    for (const key of remove ?? []) delete env[key]

    await writeSecretsStore({ projectId: id, store: { ...store, env } })
    return { keys: Object.keys(env) }
  })

  // Write the project's .env from the store, and make sure .env is gitignored.
  app.post('/api/projects/:id/secrets/write-env', async (req, reply) => {
    const { id } = req.params as { id: string }
    const dir = await getProjectDir(id)
    if (!dir) return reply.code(404).send({ error: 'Project not found' })

    const store = await readSecretsStore({ projectId: id })
    const keys = Object.keys(store.env)
    const body = keys.map((key) => `${key}=${store.env[key]}`).join('\n')
    await writeFile(join(dir, '.env'), keys.length ? `${body}\n` : '', 'utf-8')
    await ensureGitignored({ projectDir: dir, entry: '.env' })

    return { wrote: keys }
  })

  // Push secrets to GitHub Actions. Optional `keys` selects a subset.
  app.post('/api/projects/:id/secrets/push-github', async (req, reply) => {
    const { id } = req.params as { id: string }
    const dir = await getProjectDir(id)
    if (!dir) return reply.code(404).send({ error: 'Project not found' })

    const { keys } = z.object({ keys: z.array(z.string()).optional() }).parse(req.body ?? {})
    const store = await readSecretsStore({ projectId: id })
    const selected = keys ?? Object.keys(store.env)

    const pushed: string[] = []
    for (const key of selected) {
      if (!(key in store.env)) continue
      const result = await runGh({
        args: ['secret', 'set', key, '--body-file', '-'],
        cwd: dir,
        input: store.env[key],
      })
      if (result.code !== 0) {
        return reply.code(500).send({ error: result.stderr.trim() || `gh exited with code ${result.code}`, pushed })
      }
      pushed.push(key)
    }

    await writeSecretsStore({
      projectId: id,
      store: { ...store, meta: { ...store.meta, lastPushedAt: new Date().toISOString() } },
    })
    return { pushed }
  })

  // Diff GitHub's secret NAMES against the store and the manifest.
  app.get('/api/projects/:id/secrets/reconcile', async (req, reply) => {
    const { id } = req.params as { id: string }
    const dir = await getProjectDir(id)
    if (!dir) return reply.code(404).send({ error: 'Project not found' })

    const result = await runGh({ args: ['secret', 'list', '--json', 'name,updatedAt'], cwd: dir })
    if (result.code !== 0) {
      return reply.code(500).send({ error: result.stderr.trim() || `gh exited with code ${result.code}` })
    }

    const githubSecrets = z
      .array(z.object({ name: z.string(), updatedAt: z.string() }))
      .parse(JSON.parse(result.stdout || '[]'))
    const githubNames = new Set(githubSecrets.map((s) => s.name))

    const store = await readSecretsStore({ projectId: id })
    const trackedKeys = Object.keys(store.env)
    const manifest = await readDeployManifest({ projectDir: dir })
    const requiredNames = manifest?.secrets.filter((s) => s.required).map((s) => s.name) ?? []

    await writeSecretsStore({
      projectId: id,
      store: { ...store, meta: { ...store.meta, lastReconciledAt: new Date().toISOString() } },
    })

    return {
      inGitHubNotTracked: githubSecrets.filter((s) => !trackedKeys.includes(s.name)),
      trackedNotPushed: trackedKeys.filter((key) => !githubNames.has(key)),
      missingRequired: requiredNames.filter((name) => !trackedKeys.includes(name)),
    }
  })
}

// Append `entry` to the project's .gitignore if it isn't already ignored, so a
// freshly written .env can never be committed.
async function ensureGitignored({ projectDir, entry }: { projectDir: string; entry: string }): Promise<void> {
  const path = join(projectDir, '.gitignore')
  let content = ''
  try {
    content = await readFile(path, 'utf-8')
  } catch {
    // No .gitignore yet — we'll create one.
  }
  const alreadyIgnored = content.split('\n').some((line) => line.trim() === entry)
  if (alreadyIgnored) return
  const prefix = content && !content.endsWith('\n') ? '\n' : ''
  await writeFile(path, `${content}${prefix}${entry}\n`, 'utf-8')
}
