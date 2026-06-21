import 'dotenv/config'
import { createInterface } from 'node:readline/promises'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { hostname } from 'node:os'
import { randomBytes } from 'node:crypto'
import { MongoClient } from 'mongodb'
import Redis from 'ioredis'
import { expandHome } from '../bootstrap/derive.js'
import { isOnPath, run } from '../provisioning/cli.js'
import {
  listAtlasProjects,
  listAtlasClusters,
  ensureHostAtlasDbUser,
  composeMongoUri,
  hostDbUsername,
} from '../provisioning/atlas.js'
import { writeKeyFile } from '../secrets-key-file.js'
import { connectDb, closeDb, getDb } from '../db.js'
import { readSecretsStore, resolveEnvironment } from '../secrets-store.js'
import { SELF_SLUG } from '../self-secrets.js'
import { mergeEnvContent, selectPulledDownEnv, verifySelfStoreKey } from '../host-bootstrap.js'

/**
 * Host bootstrap CLI (T-088): make a freshly-cloned Dialocus checkout runnable on a
 * new host with one terminal command, run BEFORE `pnpm dev`. It resolves the
 * chicken-and-egg the rest of the multi-device pieces assume away — `MONGODB_URI`
 * and the encryption key can't come from the secrets store because reaching and
 * unlocking the store requires them. Run order on a fresh clone:
 *
 *   pnpm install  →  npm run bootstrap  →  pnpm dev
 *
 * This is HOST setup (writes `~/.dialocus/secrets-key` + `packages/api/.env`), not
 * the `bootstrap/` module that provisions managed projects. The sequence prompts
 * for a few host-specific values, pulls the rest of the secrets down from the
 * store, and prints a read-only prereq checklist. The testable logic lives in
 * `host-bootstrap.ts`; this file is the imperative I/O. NEVER prints a secret value.
 */

// `packages/api/.env`, resolved from this file (src/scripts/) so the command works
// regardless of the shell's cwd.
const ENV_PATH = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '.env')
const DEFAULT_DB_NAME = 'dialocus'

const rl = createInterface({ input: process.stdin, output: process.stdout })
const prompt = async (question: string): Promise<string> => (await rl.question(question)).trim()

// Open a throwaway client, ping, close — proving a URI works before we commit it to
// `.env`. Never echoes the URI (it carries credentials); only the driver's message.
async function testMongoConnection(uri: string): Promise<{ ok: boolean; error?: string }> {
  const client = new MongoClient(uri, { serverSelectionTimeoutMS: 8000 })
  try {
    await client.connect()
    await client.db().command({ ping: 1 })
    return { ok: true }
  } catch (err) {
    return { ok: false, error: (err as Error).message }
  } finally {
    await client.close().catch(() => {})
  }
}

// Numbered picker over a list of named choices. Re-prompts until a valid index.
async function pickFromList<T>({ items, label }: { items: T[]; label: (item: T) => string }): Promise<T> {
  items.forEach((item, i) => console.log(`  ${i + 1}. ${label(item)}`))
  for (;;) {
    const answer = await prompt(`Choose 1-${items.length}: `)
    const index = Number(answer)
    if (Number.isInteger(index) && index >= 1 && index <= items.length) return items[index - 1]
    console.log('Please enter a number from the list.')
  }
}

// Atlas branch of the URI precedence: only when `atlas` is installed AND authed.
// Picks a project + cluster, ensures THIS host's per-host DB user (creating or
// rotating its password), and composes the URI. Returns null to fall through to the
// paste prompt on any missing tool / CLI error.
async function uriFromAtlas({ dbName }: { dbName: string }): Promise<string | null> {
  if (!(await isOnPath({ bin: 'atlas' }))) return null
  const whoami = await run({ cmd: 'atlas', args: ['auth', 'whoami'] })
  if (whoami.code !== 0) return null

  const projects = await listAtlasProjects()
  if (!projects.ok || projects.projects.length === 0) {
    if (projects.error) console.log(`Atlas: ${projects.error}`)
    return null
  }
  console.log('Atlas projects:')
  const project = await pickFromList({ items: projects.projects, label: (p) => `${p.name} (${p.id})` })

  const clusters = await listAtlasClusters({ projectId: project.id })
  if (!clusters.ok || clusters.clusters.length === 0) {
    console.log(clusters.error ?? 'No clusters in that Atlas project.')
    return null
  }
  console.log('Clusters:')
  const cluster = await pickFromList({ items: clusters.clusters, label: (c) => c.name })

  const username = hostDbUsername({ hostname: hostname() })
  // URL-safe high-entropy password, matching the project flow's generator.
  const password = randomBytes(24).toString('base64url')
  console.log(`Ensuring Atlas DB user "${username}" on cluster ${cluster.name}…`)
  const ensured = await ensureHostAtlasDbUser({
    atlasProjectId: project.id,
    clusterName: cluster.name,
    username,
    password,
  })
  if (!ensured.ok) {
    console.log(`Atlas: ${ensured.error}`)
    return null
  }

  const composed = await composeMongoUri({
    clusterName: cluster.name,
    username,
    password,
    atlasProjectId: project.id,
    dbName,
  })
  if (!composed.ok || !composed.uri) {
    console.log(`Atlas: ${composed.error ?? 'could not compose a connection string'}`)
    return null
  }
  return composed.uri
}

// Establish a working MONGODB_URI in precedence order: reuse an existing one that
// connects → Atlas picker → paste. Every candidate is test-connected before it's
// accepted; the paste branch re-prompts until one works.
async function establishMongoUri({ dbName }: { dbName: string }): Promise<string> {
  const existing = process.env.MONGODB_URI
  if (existing) {
    process.stdout.write('Testing existing MONGODB_URI… ')
    const result = await testMongoConnection(existing)
    if (result.ok) {
      console.log('ok — reusing it.')
      return existing
    }
    console.log(`failed (${result.error}); setting up a new connection.`)
  }

  const fromAtlas = await uriFromAtlas({ dbName })
  if (fromAtlas) {
    process.stdout.write('Testing the composed Atlas connection… ')
    const result = await testMongoConnection(fromAtlas)
    if (result.ok) {
      console.log('ok.')
      return fromAtlas
    }
    console.log(`failed (${result.error}); falling back to pasting a URI.`)
  }

  for (;;) {
    const pasted = await prompt('Paste a full MONGODB_URI: ')
    if (!pasted) {
      console.log('A connection string is required.')
      continue
    }
    process.stdout.write('Testing… ')
    const result = await testMongoConnection(pasted)
    if (result.ok) {
      console.log('ok.')
      return pasted
    }
    console.log(`failed (${result.error}). Try again.`)
  }
}

// Merge host-owned (or pulled-down) keys into `packages/api/.env`, preserving every
// unrelated line. Never clobbers the file — reads, merges, writes back.
function writeEnvUpdates({ updates }: { updates: Record<string, string> }): void {
  const existing = existsSync(ENV_PATH) ? readFileSync(ENV_PATH, 'utf-8') : ''
  writeFileSync(ENV_PATH, mergeEnvContent({ existing, updates }))
}

const findSelfProject = async (): Promise<{ id: string } | null> => {
  const project = await getDb().collection('projects').findOne({ slug: SELF_SLUG })
  return project ? { id: project.id as string } : null
}

// Prompt for the key, write it to `~/.dialocus/secrets-key`, and verify it decrypts
// the dialocus store. Wrong key → re-prompt. A missing self-project row can't prove
// the key, so we warn and continue (self-secrets just won't resolve from the store).
async function establishAndVerifyKey(): Promise<{ selfProjectId: string | null; keyVerified: boolean }> {
  for (;;) {
    const key = await prompt('Paste the Dialocus secrets encryption key: ')
    if (!key) {
      console.log('The encryption key is required.')
      continue
    }
    writeKeyFile({ key })

    const check = await verifySelfStoreKey({ findSelfProject })
    if (check.selfProjectId === null) {
      console.warn(
        'WARN: no `dialocus` self-project row in this database — cannot verify the key, and self-secrets will not resolve from the store. Continuing.',
      )
      return { selfProjectId: null, keyVerified: false }
    }
    if (!check.keyDecrypts) {
      console.log(`That key did not decrypt the dialocus store (${check.error}). Check it and try again.`)
      continue
    }
    console.log('Key verified — it decrypts the dialocus store.')
    return { selfProjectId: check.selfProjectId, keyVerified: true }
  }
}

// Read-only Redis reachability probe. A bounded, lazy client (no endless reconnect)
// so an unreachable host fails fast instead of hanging the checklist.
async function checkRedis(): Promise<boolean> {
  const url = process.env.REDIS_URL ?? 'redis://localhost:6379'
  const client = new Redis(url, { lazyConnect: true, maxRetriesPerRequest: 1, retryStrategy: () => null })
  try {
    await client.connect()
    await client.ping()
    return true
  } catch {
    return false
  } finally {
    client.disconnect()
  }
}

async function main(): Promise<void> {
  console.log('Dialocus host bootstrap — making this checkout runnable.\n')

  // 1. Projects root (this host's). Validated absolute; the DB's global_config holds
  //    the ORIGINAL host's path, so a second device must set its own via T-070's env.
  let projectsRoot: string
  for (;;) {
    const answer = expandHome(await prompt('Absolute path where projects live on THIS host (e.g. ~/workspace): '))
    if (answer && isAbsolute(answer)) {
      projectsRoot = answer
      break
    }
    console.log('Please enter an absolute path.')
  }
  process.env.DIALOCUS_PROJECTS_ROOT = projectsRoot

  // 2. Working MONGODB_URI (reuse → Atlas → paste; test-connected).
  const dbName = process.env.MONGODB_DB ?? DEFAULT_DB_NAME
  const mongoUri = await establishMongoUri({ dbName })
  process.env.MONGODB_URI = mongoUri
  process.env.MONGODB_DB = dbName

  // 3/4. Persist host-specific config to `.env` (the key goes to its own file, not here).
  writeEnvUpdates({
    updates: { MONGODB_URI: mongoUri, MONGODB_DB: dbName, DIALOCUS_PROJECTS_ROOT: projectsRoot },
  })
  console.log(`Wrote host config to ${ENV_PATH}.`)

  await connectDb()

  // 5. Encryption key → key file, verified against the store (re-prompts on a bad key).
  const { selfProjectId, keyVerified } = await establishAndVerifyKey()

  // 6. Pull the rest of the secrets down: store → `.env`, host-specific keys preserved.
  if (selfProjectId) {
    const store = await readSecretsStore({ projectId: selfProjectId })
    const pulled = selectPulledDownEnv({ resolved: resolveEnvironment({ store, env: 'local' }) })
    writeEnvUpdates({ updates: pulled })
    console.log(
      `Materialized ${Object.keys(pulled).length} secret(s) from the dialocus store into .env (host-specific keys preserved).`,
    )
  }

  // 7. Read-only prereq checklist (check, never install).
  const redisOk = await checkRedis()
  const claudeOk = await isOnPath({ bin: 'claude' })
  const mark = (ok: boolean): string => (ok ? '✓' : '✗')
  console.log('\nPrerequisites:')
  console.log(`  ${mark(true)} MongoDB reachable with this URI`)
  console.log(`  ${mark(keyVerified)} Encryption key decrypts the dialocus store`)
  console.log(`  ${mark(selfProjectId !== null)} dialocus self-project row present`)
  console.log(`  ${mark(redisOk)} Redis reachable at ${process.env.REDIS_URL ?? 'redis://localhost:6379'}`)
  console.log(`  ${mark(claudeOk)} claude CLI on PATH`)

  // 8. Summary. Mongo/key/self-project are the gating trio; Redis + claude are the
  //    user's to install on the host before `pnpm dev`.
  const missing: string[] = []
  if (!keyVerified) missing.push('a verified encryption key (or the dialocus self-project row)')
  if (!redisOk) missing.push('Redis (needed before `pnpm dev` — the per-turn streaming bus)')
  if (!claudeOk) missing.push('the `claude` CLI (needed before `pnpm dev` — the agent loop spawns it)')

  if (missing.length === 0) {
    console.log('\nSetup complete — run `pnpm dev`.')
  } else {
    console.log('\nHost config written. Still missing before `pnpm dev`:')
    for (const item of missing) console.log(`  - ${item}`)
  }
}

main()
  .then(async () => {
    rl.close()
    await closeDb()
    process.exit(0)
  })
  .catch(async (err) => {
    console.error('ERROR: host bootstrap failed:', (err as Error).message)
    rl.close()
    await closeDb().catch(() => {})
    process.exit(1)
  })
