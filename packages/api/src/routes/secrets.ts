import type { FastifyInstance, FastifyReply } from 'fastify'
import { spawn } from 'child_process'
import { randomBytes } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { z } from 'zod'
import { DeployManifestSchema, SetSecretsKeySchema } from '@dialocus/shared'
import type { DeployManifest } from '@dialocus/shared'
import { getDb } from '../db.js'
import { resolveProjectDir } from '../project-paths.js'
import {
  readSecretsStore,
  writeSecretsStore,
  resolveEnvironment,
  describeStoreKeys,
  keyScope,
} from '../secrets-store.js'
import type { SecretsStore } from '../secrets-store.js'
import { isSecretsKeyConfigured, secretsKeySource } from '../secrets-crypto.js'
import { readKeyFile, writeKeyFile } from '../secrets-key-file.js'
import { migrateLocalSecretsToDb } from '../secrets-migrate.js'
import { parseDotEnv } from '../dotenv-parse.js'

// A freshly generated key is 32 random bytes (AES-256 worth of entropy), base64
// for a copy-pasteable string. Pasted keys must clear a sane floor so a typo or
// empty paste can't silently "configure" an unrecoverable store.
const GENERATED_KEY_BYTES = 32
const MIN_KEY_LENGTH = 16

// Every secrets endpoint needs the encryption key to read/write values (T-072).
// When it's unset the feature is locked: reply 400 with an actionable message
// instead of letting the store throw a 500. Returns true once it has replied.
function locked(reply: FastifyReply): boolean {
  if (isSecretsKeyConfigured()) return false
  reply.code(400).send({ error: 'Secrets locked: no encryption key set on this machine' })
  return true
}

// Walk up from this file to the dialocus repo root (holds templates/deploy/).
function dialocusRoot(): string {
  // This file: packages/api/src/routes/secrets.ts → root is 4 levels up
  return join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..')
}

async function getProjectDir(id: string): Promise<string | null> {
  const project = await getDb().collection('projects').findOne({ id })
  if (!project) return null
  return resolveProjectDir({ project })
}

// The GitHub-facing routes (push, reconcile) also need the project's linked gh
// login (T-100); every other route only needs the dir.
async function getProjectGithubContext(id: string): Promise<{ dir: string; githubAccount?: string } | null> {
  const project = await getDb().collection('projects').findOne({ id })
  if (!project) return null
  return {
    dir: await resolveProjectDir({ project }),
    githubAccount: project.githubAccount as string | undefined,
  }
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
// the host's auth — or the identity in `env` (`GH_TOKEN`, resolved per chosen
// account: gh has no per-command account flag — T-097). Value is passed via
// stdin (gh secret set reads the value from stdin when --body is absent) so it
// never lands in argv; env values may be secrets and are never logged. Never
// rejects — failures come back as { code, stderr }.
type GhResult = { code: number; stdout: string; stderr: string }
type GhRunner = (opts: { args: string[]; cwd: string; input?: string; env?: Record<string, string> }) => Promise<GhResult>

function runGh({
  args,
  cwd,
  input,
  env,
}: {
  args: string[]
  cwd: string
  input?: string
  env?: Record<string, string>
}): Promise<GhResult> {
  return new Promise((resolve) => {
    const child = spawn('gh', args, env ? { cwd, env: { ...process.env, ...env } } : { cwd })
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

// prod is the deploy target — required-but-missing, push, and reconcile are all
// computed against the prod environment's resolved set.
const DEPLOY_ENV = 'prod'

// Resolve the GH_TOKEN env that runs this module's gh calls as the project's
// linked login (T-097/T-100). Mirrors provisioning's `resolveGhEnv`, but goes
// through this module's injectable gh-only runner. No account → undefined env
// (the host's active login). A failure names the missing login; the caller
// must return it without attempting any gh call.
async function resolveGhTokenEnv({
  githubAccount,
  dir,
  gh,
}: {
  githubAccount?: string
  dir: string
  gh: GhRunner
}): Promise<{ ok: true; env?: Record<string, string> } | { ok: false; error: string }> {
  if (!githubAccount) return { ok: true }
  const token = await gh({ args: ['auth', 'token', '--user', githubAccount], cwd: dir })
  const value = token.stdout.trim()
  if (token.code !== 0 || !value) {
    const detail =
      token.code !== 0
        ? token.stderr.trim() || `gh exited with code ${token.code}`
        : 'gh auth token returned no token'
    return { ok: false, error: `gh login ${githubAccount} not authed on this host (${detail})` }
  }
  return { ok: true, env: { GH_TOKEN: value } }
}

// Push prod's resolved secret values to GitHub Actions via `gh secret set`
// (values via stdin, never argv). Optional `keys` selects a subset. Optional
// `githubAccount` runs the push as that gh login (token resolved once, passed
// as GH_TOKEN in env — T-097); absent = the active login. Exported so the
// bootstrap runner (T-059) reuses the same push its `pushSecrets` step needs.
// Never throws — a gh failure comes back as `{ ok: false }` with what was pushed.
export async function pushSecretsToGithub({
  projectId,
  dir,
  keys,
  githubAccount,
  gh = runGh,
}: {
  projectId: string
  dir: string
  keys?: string[]
  githubAccount?: string
  gh?: GhRunner
}): Promise<{ ok: true; pushed: string[] } | { ok: false; error: string; pushed: string[] }> {
  const resolved = await resolveGhTokenEnv({ githubAccount, dir, gh })
  if (!resolved.ok) return { ok: false, error: resolved.error, pushed: [] }
  const ghEnv = resolved.env

  const store = await readSecretsStore({ projectId })
  const prodResolved = resolveEnvironment({ store, env: DEPLOY_ENV })
  const selected = keys ?? Object.keys(prodResolved)

  const pushed: string[] = []
  for (const key of selected) {
    if (!(key in prodResolved)) continue
    const result = await gh({ args: ['secret', 'set', key], cwd: dir, input: prodResolved[key], env: ghEnv })
    if (result.code !== 0) {
      return { ok: false, error: result.stderr.trim() || `gh exited with code ${result.code}`, pushed }
    }
    pushed.push(key)
  }

  await writeSecretsStore({
    projectId,
    store: { ...store, meta: { ...store.meta, lastPushedAt: new Date().toISOString() } },
  })
  return { ok: true, pushed }
}

// Diff GitHub's secret NAMES (via `gh secret list` — the read counterpart of
// the push above) against prod's resolved keys and the manifest's required
// names. The gh read runs as the project's linked login when `githubAccount`
// is set (T-100); a token-resolution failure comes back as `{ ok: false }`
// naming the login, with no gh call made. Extracted from the route so the env
// threading is unit-testable with an injected gh runner.
export async function reconcileGithubSecrets({
  projectId,
  dir,
  githubAccount,
  gh = runGh,
}: {
  projectId: string
  dir: string
  githubAccount?: string
  gh?: GhRunner
}): Promise<
  | {
      ok: true
      inGitHubNotTracked: { name: string; updatedAt: string }[]
      trackedNotPushed: string[]
      missingRequired: string[]
    }
  | { ok: false; error: string }
> {
  const resolved = await resolveGhTokenEnv({ githubAccount, dir, gh })
  if (!resolved.ok) return { ok: false, error: resolved.error }

  const result = await gh({ args: ['secret', 'list', '--json', 'name,updatedAt'], cwd: dir, env: resolved.env })
  if (result.code !== 0) {
    return { ok: false, error: result.stderr.trim() || `gh exited with code ${result.code}` }
  }

  const githubSecrets = z
    .array(z.object({ name: z.string(), updatedAt: z.string() }))
    .parse(JSON.parse(result.stdout || '[]'))
  const githubNames = new Set(githubSecrets.map((s) => s.name))

  const store = await readSecretsStore({ projectId })
  const trackedKeys = Object.keys(resolveEnvironment({ store, env: DEPLOY_ENV }))
  const manifest = await readDeployManifest({ projectDir: dir })
  const requiredNames = manifest?.secrets.filter((s) => s.required).map((s) => s.name) ?? []

  await writeSecretsStore({
    projectId,
    store: { ...store, meta: { ...store.meta, lastReconciledAt: new Date().toISOString() } },
  })

  return {
    ok: true,
    inGitHubNotTracked: githubSecrets.filter((s) => !trackedKeys.includes(s.name)),
    trackedNotPushed: trackedKeys.filter((key) => !githubNames.has(key)),
    missingRequired: requiredNames.filter((name) => !trackedKeys.includes(name)),
  }
}

export function registerSecretsRoutes({ app }: { app: FastifyInstance }): void {
  // ── Host-level encryption KEY management (T-074) ──────────────────────────
  // These configure the AES master key that unlocks every project's secrets.
  // They're host-scoped, not project-scoped, but colocated here (same concept).
  // The `locked()` guard does NOT apply — their whole job is to inspect/set the
  // key. Acknowledged tradeoff: the key is set/revealed through a no-auth endpoint
  // and lands in cleartext on disk — acceptable for this single-user, local,
  // on-device app, matching the existing `.env` posture.

  // Whether this host can decrypt secrets and where the key comes from. Never
  // returns the value. Global Settings reads this instead of inferring lock state
  // from a 400 on the per-project list call.
  app.get('/api/secrets/key-status', async () => {
    return { configured: isSecretsKeyConfigured(), source: secretsKeySource() }
  })

  // Reveal the active key so it can be copied to another machine — same risk class
  // as the per-secret reveal endpoints.
  app.get('/api/secrets/key', async (req, reply) => {
    const source = secretsKeySource()
    if (source === null) return reply.code(400).send({ error: 'Secrets locked: no encryption key set on this machine' })
    const key = source === 'env' ? process.env.DIALOCUS_SECRETS_KEY! : readKeyFile()!
    return { key, source }
  })

  // Set the key from the UI: generate one (first-time setup) or paste an existing
  // one (unlock a second machine with the first's key). Additive only — refuses
  // when a key is already active (rotation would orphan all existing ciphertext;
  // change it by deleting the file yourself). On success, migrate any legacy local
  // secrets into the encrypted DB immediately so they're usable without a restart.
  app.post('/api/secrets/key', async (req, reply) => {
    if (process.env.DIALOCUS_SECRETS_KEY) {
      return reply.code(409).send({
        error: 'The encryption key is managed by DIALOCUS_SECRETS_KEY on this host — unset the env var to manage it from the UI',
      })
    }
    if (readKeyFile()) {
      return reply.code(409).send({
        error: 'An encryption key is already set on this machine. Rotation is out of scope — delete ~/.dialocus/secrets-key manually to change it.',
      })
    }

    const { generate, key: pasted } = SetSecretsKeySchema.parse(req.body ?? {})
    let key: string
    if (generate) {
      key = randomBytes(GENERATED_KEY_BYTES).toString('base64')
    } else if (pasted !== undefined) {
      const trimmed = pasted.trim()
      if (trimmed.length < MIN_KEY_LENGTH) {
        return reply.code(400).send({ error: `Key must be at least ${MIN_KEY_LENGTH} characters` })
      }
      key = trimmed
    } else {
      return reply.code(400).send({ error: 'Provide { generate: true } or a key to set' })
    }

    writeKeyFile({ key })
    // The feature is now unlocked — pull legacy ~/.dialocus/projects/*.json secrets
    // into the encrypted DB now that we can encrypt (mirrors the startup migration).
    await migrateLocalSecretsToDb()
    return { source: 'file', key }
  })

  // Structure only — environments, every key with its scope, and the manifest's
  // required/optional names. Never returns values; `missingRequired` is a DEPLOY
  // (prod) concept, so it's measured against resolve('prod').
  app.get('/api/projects/:id/secrets', async (req, reply) => {
    if (locked(reply)) return
    const { id } = req.params as { id: string }
    const dir = await getProjectDir(id)
    if (!dir) return reply.code(404).send({ error: 'Project not found' })

    const store = await readSecretsStore({ projectId: id })
    const manifest = await readDeployManifest({ projectDir: dir })
    const required = manifest?.secrets.filter((s) => s.required).map((s) => s.name) ?? []
    const optional = manifest?.secrets.filter((s) => !s.required).map((s) => s.name) ?? []
    const prodResolved = resolveEnvironment({ store, env: DEPLOY_ENV })

    return {
      environments: store.environments,
      keys: describeStoreKeys({ store }),
      meta: store.meta,
      required,
      optional,
      missingRequired: required.filter((name) => !(name in prodResolved)),
    }
  })

  // Reveal a single value for an environment. Shared keys ignore `env`; per-env
  // keys return the active environment's value (empty if unset there).
  app.get('/api/projects/:id/secrets/:key', async (req, reply) => {
    if (locked(reply)) return
    const { id, key } = req.params as { id: string; key: string }
    const { env } = z.object({ env: z.string().default('local') }).parse(req.query ?? {})
    const dir = await getProjectDir(id)
    if (!dir) return reply.code(404).send({ error: 'Project not found' })

    const store = await readSecretsStore({ projectId: id })
    const scope = keyScope({ store, key })
    if (scope === 'shared') return { key, value: store.shared[key] }
    if (scope === 'perEnv') return { key, value: store.byEnvironment[env]?.[key] ?? '' }
    return reply.code(404).send({ error: 'Secret not found' })
  })

  // Patch values WITHIN their current scope (scope changes go through /scope).
  // A patch — not a full replace — keeps the masked editor honest: it only knows
  // the values the user revealed or typed, so it can't safely resend the rest.
  app.put('/api/projects/:id/secrets', async (req, reply) => {
    if (locked(reply)) return
    const { id } = req.params as { id: string }
    const dir = await getProjectDir(id)
    if (!dir) return reply.code(404).send({ error: 'Project not found' })

    const patchSchema = z.object({ set: z.record(z.string()).optional(), remove: z.array(z.string()).optional() })
    const { shared, byEnvironment } = z
      .object({ shared: patchSchema.optional(), byEnvironment: z.record(patchSchema).optional() })
      .parse(req.body ?? {})

    const store = await readSecretsStore({ projectId: id })

    const newShared = { ...store.shared, ...(shared?.set ?? {}) }
    for (const key of shared?.remove ?? []) delete newShared[key]

    const newByEnvironment: Record<string, Record<string, string>> = {}
    for (const env of store.environments) newByEnvironment[env] = { ...(store.byEnvironment[env] ?? {}) }
    for (const [env, patch] of Object.entries(byEnvironment ?? {})) {
      if (!store.environments.includes(env)) {
        return reply.code(400).send({ error: `Unknown environment: ${env}` })
      }
      newByEnvironment[env] = { ...newByEnvironment[env], ...(patch.set ?? {}) }
      for (const key of patch.remove ?? []) delete newByEnvironment[env][key]
    }

    // Defend the invariant: applying these sets must not land a key in both layers.
    const perEnvKeys = new Set<string>()
    for (const env of store.environments) for (const key of Object.keys(newByEnvironment[env])) perEnvKeys.add(key)
    const conflict = Object.keys(newShared).find((key) => perEnvKeys.has(key))
    if (conflict) {
      return reply.code(400).send({ error: `Key "${conflict}" cannot be both shared and per-environment` })
    }

    const next: SecretsStore = { ...store, shared: newShared, byEnvironment: newByEnvironment }
    await writeSecretsStore({ projectId: id, store: next })
    return { keys: describeStoreKeys({ store: next }) }
  })

  // Move a key between layers, value-preserving and server-side — so the client
  // never has to reveal a value just to fork it across environments.
  app.post('/api/projects/:id/secrets/scope', async (req, reply) => {
    if (locked(reply)) return
    const { id } = req.params as { id: string }
    const dir = await getProjectDir(id)
    if (!dir) return reply.code(404).send({ error: 'Project not found' })

    const { key, scope, fromEnv } = z
      .object({ key: z.string(), scope: z.enum(['shared', 'perEnv']), fromEnv: z.string().optional() })
      .parse(req.body ?? {})

    const store = await readSecretsStore({ projectId: id })
    const next: SecretsStore = {
      ...store,
      shared: { ...store.shared },
      byEnvironment: Object.fromEntries(store.environments.map((env) => [env, { ...(store.byEnvironment[env] ?? {}) }])),
    }

    if (scope === 'perEnv') {
      if (!(key in next.shared)) return reply.code(400).send({ error: `"${key}" is not a shared secret` })
      const value = next.shared[key]
      for (const env of next.environments) next.byEnvironment[env][key] = value
      delete next.shared[key]
    } else {
      if (keyScope({ store, key }) !== 'perEnv') {
        return reply.code(400).send({ error: `"${key}" is not a per-environment secret` })
      }
      if (!fromEnv) return reply.code(400).send({ error: 'fromEnv is required when collapsing to shared' })
      if (!store.environments.includes(fromEnv)) {
        return reply.code(400).send({ error: `Unknown environment: ${fromEnv}` })
      }
      // Keep the value the user is looking at; the other environments' values
      // for this key are intentionally discarded (the UI warns first).
      next.shared[key] = next.byEnvironment[fromEnv]?.[key] ?? ''
      for (const env of next.environments) delete next.byEnvironment[env][key]
    }

    await writeSecretsStore({ projectId: id, store: next })
    return { keys: describeStoreKeys({ store: next }) }
  })

  // Manage the environment list. `local` and `prod` are permanent. Removing an
  // env drops its per-env values; shared keys are untouched.
  app.post('/api/projects/:id/secrets/environments', async (req, reply) => {
    if (locked(reply)) return
    const { id } = req.params as { id: string }
    const dir = await getProjectDir(id)
    if (!dir) return reply.code(404).send({ error: 'Project not found' })

    const envName = z.string().regex(/^[a-z][a-z0-9-]*$/, 'Use lowercase letters, digits and dashes')
    const { add, remove } = z
      .object({ add: z.array(envName).optional(), remove: z.array(z.string()).optional() })
      .parse(req.body ?? {})

    const store = await readSecretsStore({ projectId: id })
    const environments = [...store.environments]
    const byEnvironment: Record<string, Record<string, string>> = { ...store.byEnvironment }

    for (const env of add ?? []) {
      if (environments.includes(env)) continue
      environments.push(env)
      byEnvironment[env] = {}
    }
    for (const env of remove ?? []) {
      if (env === 'local' || env === 'prod') {
        return reply.code(400).send({ error: `"${env}" is a permanent environment and can't be removed` })
      }
      const at = environments.indexOf(env)
      if (at !== -1) environments.splice(at, 1)
      delete byEnvironment[env]
    }

    await writeSecretsStore({ projectId: id, store: { ...store, environments, byEnvironment } })
    return { environments }
  })

  // Write the project's .env from one environment's resolved set, and make sure
  // .env is gitignored. The store keeps every environment's layers intact, so
  // writing `local` then `prod` each materializes that env without losing the other.
  app.post('/api/projects/:id/secrets/write-env', async (req, reply) => {
    if (locked(reply)) return
    const { id } = req.params as { id: string }
    const dir = await getProjectDir(id)
    if (!dir) return reply.code(404).send({ error: 'Project not found' })

    const { env } = z.object({ env: z.string().default('local') }).parse(req.body ?? {})
    const store = await readSecretsStore({ projectId: id })
    if (!store.environments.includes(env)) return reply.code(400).send({ error: `Unknown environment: ${env}` })

    const resolved = resolveEnvironment({ store, env })
    const keys = Object.keys(resolved)
    const body = keys.map((key) => `${key}=${resolved[key]}`).join('\n')
    await writeFile(join(dir, '.env'), keys.length ? `${body}\n` : '', 'utf-8')
    await ensureGitignored({ projectDir: dir, entry: '.env' })

    return { env, wrote: keys }
  })

  // Read the project's .env back into the store — the values-into-the-UI flow.
  // Preview (apply falsy) returns the diff with NO writes and NO values; apply
  // merges per the import target rule (existing scope wins; new keys → per-env).
  app.post('/api/projects/:id/secrets/import-env', async (req, reply) => {
    if (locked(reply)) return
    const { id } = req.params as { id: string }
    const dir = await getProjectDir(id)
    if (!dir) return reply.code(404).send({ error: 'Project not found' })

    const { env, apply } = z
      .object({ env: z.string().default('local'), apply: z.boolean().optional() })
      .parse(req.body ?? {})
    const store = await readSecretsStore({ projectId: id })
    if (!store.environments.includes(env)) return reply.code(400).send({ error: `Unknown environment: ${env}` })

    let content: string
    try {
      content = await readFile(join(dir, '.env'), 'utf-8')
    } catch {
      return reply.code(400).send({ error: 'No .env file in the project to import' })
    }
    const imported = parseDotEnv(content)
    const resolved = resolveEnvironment({ store, env })

    // Diff each imported key against the store + this env's resolved value.
    // Entries carry key + scope only — never values (a `changed` shared value
    // would otherwise leak a tracked secret).
    const added: { key: string; scope: 'perEnv' }[] = []
    const changed: { key: string; scope: 'shared' | 'perEnv'; affectsAllEnvironments?: boolean }[] = []
    const unchanged: { key: string; scope: 'shared' | 'perEnv' }[] = []
    for (const [key, value] of Object.entries(imported)) {
      const scope = keyScope({ store, key })
      if (scope === null) {
        added.push({ key, scope: 'perEnv' })
      } else if ((resolved[key] ?? '') === value) {
        unchanged.push({ key, scope })
      } else {
        changed.push(scope === 'shared' ? { key, scope, affectsAllEnvironments: true } : { key, scope })
      }
    }

    if (!apply) return { applied: false, new: added, changed, unchanged }

    const next: SecretsStore = {
      ...store,
      shared: { ...store.shared },
      byEnvironment: Object.fromEntries(store.environments.map((e) => [e, { ...(store.byEnvironment[e] ?? {}) }])),
    }
    for (const [key, value] of Object.entries(imported)) {
      // Import target rule: existing shared → shared (all envs); existing per-env
      // → this env; new → this env (a .env is one environment's materialized truth).
      if (keyScope({ store, key }) === 'shared') next.shared[key] = value
      else next.byEnvironment[env][key] = value
    }
    await writeSecretsStore({ projectId: id, store: next })
    return { applied: true, new: added, changed, unchanged }
  })

  // Push prod's resolved values to GitHub Actions, as the project's linked gh
  // login when one is set (T-100). Optional `keys` selects a subset.
  app.post('/api/projects/:id/secrets/push-github', async (req, reply) => {
    if (locked(reply)) return
    const { id } = req.params as { id: string }
    const ctx = await getProjectGithubContext(id)
    if (!ctx) return reply.code(404).send({ error: 'Project not found' })

    const { keys } = z.object({ keys: z.array(z.string()).optional() }).parse(req.body ?? {})
    const result = await pushSecretsToGithub({ projectId: id, dir: ctx.dir, keys, githubAccount: ctx.githubAccount })
    if (!result.ok) return reply.code(500).send({ error: result.error, pushed: result.pushed })
    return { pushed: result.pushed }
  })

  // Diff GitHub's secret NAMES against prod's resolved keys and the manifest.
  app.get('/api/projects/:id/secrets/reconcile', async (req, reply) => {
    if (locked(reply)) return
    const { id } = req.params as { id: string }
    const ctx = await getProjectGithubContext(id)
    if (!ctx) return reply.code(404).send({ error: 'Project not found' })

    const result = await reconcileGithubSecrets({ projectId: id, dir: ctx.dir, githubAccount: ctx.githubAccount })
    if (!result.ok) return reply.code(500).send({ error: result.error })
    const { ok: _ok, ...diff } = result
    return diff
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
