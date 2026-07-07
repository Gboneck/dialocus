import { test, before, after, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import type { BootstrapParams } from '@dialocus/shared'
import type { ProjectDoc } from '../routes/deploy.js'
import type { SecretsStore } from '../secrets-store.js'
import { connectDb, closeDb, getDb } from '../db.js'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { slug, deriveBootstrapParams, expandHome } from './derive.js'
import type { BootstrapEffects } from './effects.js'
import {
  createBootstrapRun,
  executeRun,
  getBootstrapRun,
  abortBootstrapRun,
  teardownBootstrapResources,
} from './runner.js'

// Real Mongo for the run record (STANDARDS: don't mock the DB). Provisioning and
// the other effects are faked at the module boundary so the sequencer is tested
// deterministically with no live CLI / filesystem.
before(async () => {
  process.env.MONGODB_DB = 'dialocus_test_bootstrap'
  await connectDb()
})
after(async () => {
  await getDb().collection('bootstrap_runs').deleteMany({})
  await closeDb()
})
beforeEach(async () => {
  await getDb().collection('bootstrap_runs').deleteMany({})
})

function testParams(overrides: Partial<BootstrapParams> = {}): BootstrapParams {
  return {
    name: 'My App',
    directory: '/tmp/my-app',
    gcpProject: 'my-app-ab12',
    region: 'us-central1',
    apiServiceName: 'my-app-api',
    firebaseProject: 'my-app-ab12',
    hostingSite: 'my-app-ab12',
    billingAccountId: 'B-123',
    githubRepo: 'my-app',
    githubVisibility: 'private',
    atlasProjectId: 'atlasP',
    clusterName: 'C0',
    dbName: 'my-app',
    ...overrides,
  }
}

// A full fake BootstrapEffects whose cloud/local effects all succeed. `log`
// records which effects ran (to assert resume skips finished steps). An in-memory
// project + store make the steps that read them behave like the real ones.
function fakeEffects(overrides: Partial<BootstrapEffects> = {}): BootstrapEffects & { log: string[] } {
  const log: string[] = []
  let project: ProjectDoc | null = null
  let store: SecretsStore = { environments: ['local', 'prod'], shared: {}, byEnvironment: { local: {}, prod: {} }, meta: {} }

  const base: BootstrapEffects = {
    makeDirectory: async () => { log.push('makeDirectory') },
    removeDirectory: async () => { log.push('removeDirectory') },
    isGitRepo: async () => false,
    gitInit: async () => { log.push('gitInit'); return { ok: true } },
    copySkeleton: async () => { log.push('copySkeleton') },
    syncDocs: async () => { log.push('syncDocs'); return true },
    scaffoldDeploy: async () => { log.push('scaffoldDeploy'); return { ok: true } },
    pushSecrets: async () => { log.push('pushSecrets'); return { ok: true, pushed: [] } },
    readSecretsStore: async () => store,
    writeSecretsStore: async ({ store: s }) => { store = s },
    findProject: async () => project,
    insertProject: async (p) => { log.push('insertProject'); project = p as ProjectDoc },
    setProjectGithubRepo: async ({ githubRepo }) => { if (project) project.githubRepo = githubRepo },
    ensureGcpProject: async () => { log.push('ensureGcpProject'); return { ok: true, created: true } },
    createServiceAccountKey: async () => ({ ok: true, key: 'FAKE_KEY' }),
    ensureFirebaseProject: async () => ({ ok: true, added: true }),
    ensureHostingSite: async () => ({ ok: true, created: true }),
    ensureAtlasDbUser: async () => ({ ok: true, created: true }),
    composeMongoUri: async () => ({ ok: true, uri: 'mongodb+srv://u:p@host/db?retryWrites=true' }),
    ensureRepo: async () => ({ ok: true, created: true }),
    pushInitialCommit: async () => ({ ok: true, pushed: true }),
    deleteGcpProject: async () => { log.push('deleteGcpProject'); return { ok: true } },
    deleteHostingSite: async () => ({ ok: true }),
    deleteAtlasDbUser: async () => ({ ok: true }),
    deleteRepo: async () => ({ ok: true }),
    generatePassword: () => 'pw',
  }
  return Object.assign({ ...base, ...overrides }, { log })
}

const ANTHROPIC = { ANTHROPIC_API_KEY: 'sk-test' }

// --- Param derivation (pure) ---

test('slug is lowercase, hyphenated, npm-safe', () => {
  assert.equal(slug('My Cool App!'), 'my-cool-app')
  assert.equal(slug('  Trailing--Spaces  '), 'trailing-spaces')
  assert.equal(slug('already-good'), 'already-good')
})

test('deriveBootstrapParams: -api suffix, globally-unique ids carry the suffix', () => {
  const params = deriveBootstrapParams({
    name: 'My App',
    suffix: 'ab12',
    projectsRoot: '/home/me/workspace',
    atlasProjectId: 'P1',
    atlasClusterName: 'C0',
  })
  assert.equal(params.directory, '/home/me/workspace/my-app')
  assert.equal(params.apiServiceName, 'my-app-api')
  assert.equal(params.gcpProject, 'my-app-ab12')
  assert.equal(params.firebaseProject, 'my-app-ab12') // firebaseProject == gcpProject
  assert.equal(params.hostingSite, 'my-app-ab12')
  assert.equal(params.githubRepo, 'my-app') // not globally unique → no suffix
  assert.equal(params.dbName, 'my-app')
  assert.equal(params.atlasProjectId, 'P1')
  assert.equal(params.clusterName, 'C0')
})

test('deriveBootstrapParams: absent Atlas config leaves Atlas params undefined', () => {
  const params = deriveBootstrapParams({ name: 'App', suffix: 'x', projectsRoot: '/w' })
  assert.equal(params.atlasProjectId, undefined)
  assert.equal(params.clusterName, undefined)
})

test('expandHome: leading ~ resolves to the home directory, other paths unchanged', () => {
  assert.equal(expandHome('~/workspace'), join(homedir(), 'workspace'))
  assert.equal(expandHome('~'), homedir())
  assert.equal(expandHome('/Users/neal/workspace'), '/Users/neal/workspace') // already absolute
  assert.equal(expandHome('workspace'), 'workspace') // relative, no ~ → unchanged (route rejects as non-absolute)
})

// --- Sequencer ---

test('a run progresses through every step to completed', async () => {
  const run = await createBootstrapRun({ params: testParams() })
  await executeRun({ projectId: run.projectId, effects: fakeEffects(), manualSecrets: ANTHROPIC })

  const after = await getBootstrapRun({ projectId: run.projectId })
  assert.ok(after)
  assert.equal(after.status, 'completed')
  assert.equal(after.currentStepKey, null)
  assert.ok(after.steps.every((s) => s.status === 'succeeded' || s.status === 'skipped'))
})

test('provisionMongo is skipped (not failed) when no Atlas cluster is configured', async () => {
  const run = await createBootstrapRun({ params: testParams({ atlasProjectId: undefined, clusterName: undefined }) })
  await executeRun({ projectId: run.projectId, effects: fakeEffects(), manualSecrets: ANTHROPIC })

  const after = await getBootstrapRun({ projectId: run.projectId })
  assert.ok(after)
  assert.equal(after.status, 'completed')
  assert.equal(after.steps.find((s) => s.key === 'provisionMongo')?.status, 'skipped')
})

test('a failing step sets failed and halts the run', async () => {
  const run = await createBootstrapRun({ params: testParams() })
  const effects = fakeEffects({
    ensureGcpProject: async () => ({ ok: false, created: false, error: 'billing denied' }),
  })
  await executeRun({ projectId: run.projectId, effects, manualSecrets: ANTHROPIC })

  const after = await getBootstrapRun({ projectId: run.projectId })
  assert.ok(after)
  assert.equal(after.status, 'failed')

  const gcp = after.steps.find((s) => s.key === 'provisionGcp')!
  assert.equal(gcp.status, 'failed')
  assert.equal(gcp.error, 'billing denied')
  // Steps before it succeeded; steps after it never ran.
  assert.equal(after.steps.find((s) => s.key === 'createProjectRecord')?.status, 'succeeded')
  assert.equal(after.steps.find((s) => s.key === 'provisionFirebase')?.status, 'pending')
})

test('a workflow-scope push rejection becomes an actionable, resumable error', async () => {
  const run = await createBootstrapRun({ params: testParams() })
  // The initial commit carries `.github/workflows/deploy.yml`; GitHub rejects the
  // push when the gh OAuth token lacks the `workflow` scope. The opaque git reject
  // should surface as the gh auth refresh remediation, with the run left failed
  // (resumable) — not the raw remote message.
  const effects = fakeEffects({
    pushInitialCommit: async () => ({
      ok: false,
      pushed: false,
      error:
        '! [remote rejected] main -> main (refusing to allow an OAuth App to create or update workflow `.github/workflows/deploy.yml` without `workflow` scope)',
    }),
  })
  await executeRun({ projectId: run.projectId, effects, manualSecrets: ANTHROPIC })

  const after = await getBootstrapRun({ projectId: run.projectId })
  assert.ok(after)
  assert.equal(after.status, 'failed')
  const step = after.steps.find((s) => s.key === 'createGithubRepo')!
  assert.equal(step.status, 'failed')
  assert.match(step.error!, /gh auth refresh -h github\.com -s workflow/)
})

test('resume restarts at the first incomplete step and skips succeeded ones', async () => {
  const run = await createBootstrapRun({ params: testParams() })

  // First pass fails at provisionGcp.
  await executeRun({
    projectId: run.projectId,
    effects: fakeEffects({ ensureGcpProject: async () => ({ ok: false, created: false, error: 'x' }) }),
    manualSecrets: ANTHROPIC,
  })

  // Re-enter the sequencer (what resume does) with everything passing; a fresh
  // fake whose log shows which steps actually re-ran.
  const resumed = fakeEffects()
  await executeRun({ projectId: run.projectId, effects: resumed, manualSecrets: ANTHROPIC })

  const after = await getBootstrapRun({ projectId: run.projectId })
  assert.ok(after)
  assert.equal(after.status, 'completed')
  // Already-succeeded local steps were NOT re-run on resume...
  assert.ok(!resumed.log.includes('insertProject'))
  assert.ok(!resumed.log.includes('makeDirectory'))
  // ...but the previously-failed step and everything after it did.
  assert.ok(resumed.log.includes('ensureGcpProject'))
  assert.ok(resumed.log.includes('pushSecrets'))
})

test('abort halts before the next step and leaves the in-flight step re-runnable', async () => {
  const run = await createBootstrapRun({ params: testParams() })
  // gitInit aborts the run mid-step (sets status aborted in Mongo) but returns ok.
  const effects = fakeEffects({
    gitInit: async () => {
      await abortBootstrapRun({ projectId: run.projectId })
      return { ok: true }
    },
  })
  await executeRun({ projectId: run.projectId, effects, manualSecrets: ANTHROPIC })

  const after = await getBootstrapRun({ projectId: run.projectId })
  assert.ok(after)
  assert.equal(after.status, 'aborted')
  assert.equal(after.steps.find((s) => s.key === 'gitInit')?.status, 'pending') // re-runnable
  assert.equal(after.steps.find((s) => s.key === 'copySkeleton')?.status, 'pending') // never started
  assert.equal(after.steps.find((s) => s.key === 'createDirectory')?.status, 'succeeded') // already done
})

test('teardown destroys a resource and flips its owning step back to pending', async () => {
  const run = await createBootstrapRun({ params: testParams() })
  await executeRun({ projectId: run.projectId, effects: fakeEffects(), manualSecrets: ANTHROPIC })

  const effects = fakeEffects()
  const result = await teardownBootstrapResources({ projectId: run.projectId, stepKeys: ['createDirectory'], effects })
  assert.ok(result)
  assert.equal(result.results[0].ok, true)
  assert.ok(effects.log.includes('removeDirectory'))

  const dirStep = result.run.steps.find((s) => s.key === 'createDirectory')!
  assert.equal(dirStep.status, 'pending')
  assert.equal(dirStep.createdResource, undefined)
})

test('chosen identities flow from params into every primitive, onto the project doc, and into teardown (T-097)', async () => {
  const run = await createBootstrapRun({
    params: testParams({
      gcloudAccount: 'g@work.com',
      firebaseAccount: 'f@work.com',
      githubAccount: 'work-neal',
      atlasProfile: 'work',
    }),
  })

  // Capture the identity each primitive was invoked with.
  const identity: Record<string, string | undefined> = {}
  let insertedProject: Record<string, unknown> | undefined
  const effects = fakeEffects()
  const originalInsert = effects.insertProject
  effects.insertProject = async (p) => { insertedProject = p; await originalInsert(p) }
  effects.ensureGcpProject = async (a) => { identity.ensureGcpProject = a.account; return { ok: true, created: true } }
  effects.createServiceAccountKey = async (a) => { identity.createServiceAccountKey = a.account; return { ok: true, key: 'K' } }
  effects.ensureFirebaseProject = async (a) => { identity.ensureFirebaseProject = a.account; return { ok: true, added: true } }
  effects.ensureHostingSite = async (a) => { identity.ensureHostingSite = a.account; return { ok: true, created: true } }
  effects.ensureAtlasDbUser = async (a) => { identity.ensureAtlasDbUser = a.profile; return { ok: true, created: true } }
  effects.composeMongoUri = async (a) => { identity.composeMongoUri = a.profile; return { ok: true, uri: 'mongodb+srv://u:p@h/db' } }
  effects.ensureRepo = async (a) => { identity.ensureRepo = a.account; return { ok: true, created: true } }
  effects.pushInitialCommit = async (a) => { identity.pushInitialCommit = a.account; return { ok: true, pushed: true } }
  effects.pushSecrets = async (a) => { identity.pushSecrets = a.githubAccount; return { ok: true, pushed: [] } }
  await executeRun({ projectId: run.projectId, effects, manualSecrets: ANTHROPIC })

  const after = await getBootstrapRun({ projectId: run.projectId })
  assert.equal(after?.status, 'completed')
  assert.deepEqual(identity, {
    ensureGcpProject: 'g@work.com',
    createServiceAccountKey: 'g@work.com',
    ensureFirebaseProject: 'f@work.com',
    ensureHostingSite: 'f@work.com',
    ensureAtlasDbUser: 'work',
    composeMongoUri: 'work',
    ensureRepo: 'work-neal',
    pushInitialCommit: 'work-neal',
    pushSecrets: 'work-neal',
  })

  // The identities land on the project record for post-bootstrap consumers.
  assert.equal(insertedProject?.gcloudAccount, 'g@work.com')
  assert.equal(insertedProject?.firebaseAccount, 'f@work.com')
  assert.equal(insertedProject?.githubAccount, 'work-neal')
  assert.equal(insertedProject?.atlasProfile, 'work')

  // Teardown replays the same identities from the run's persisted params.
  const torn: Record<string, string | undefined> = {}
  const teardownEffects = fakeEffects()
  teardownEffects.deleteGcpProject = async (a) => { torn.deleteGcpProject = a.account; return { ok: true } }
  teardownEffects.deleteHostingSite = async (a) => { torn.deleteHostingSite = a.account; return { ok: true } }
  teardownEffects.deleteAtlasDbUser = async (a) => { torn.deleteAtlasDbUser = a.profile; return { ok: true } }
  teardownEffects.deleteRepo = async (a) => { torn.deleteRepo = a.account; return { ok: true } }
  await teardownBootstrapResources({
    projectId: run.projectId,
    stepKeys: ['provisionGcp', 'provisionFirebase', 'provisionMongo', 'createGithubRepo'],
    effects: teardownEffects,
  })
  assert.deepEqual(torn, {
    deleteGcpProject: 'g@work.com',
    deleteHostingSite: 'f@work.com',
    deleteAtlasDbUser: 'work',
    deleteRepo: 'work-neal',
  })
})

test('absent identities leave the primitives on the implicit-active login and off the project doc', async () => {
  const run = await createBootstrapRun({ params: testParams() })
  let insertedProject: Record<string, unknown> | undefined
  let gcpAccount: string | undefined = 'sentinel'
  const effects = fakeEffects()
  const originalInsert = effects.insertProject
  effects.insertProject = async (p) => { insertedProject = p; await originalInsert(p) }
  effects.ensureGcpProject = async (a) => { gcpAccount = a.account; return { ok: true, created: true } }
  await executeRun({ projectId: run.projectId, effects, manualSecrets: ANTHROPIC })

  assert.equal(gcpAccount, undefined)
  // Conditionally-spread: absent identities must not land as null/undefined keys
  // (Mongo would persist undefined as null and fail the schema on read).
  assert.ok(insertedProject && !('gcloudAccount' in insertedProject))
  assert.ok(insertedProject && !('githubAccount' in insertedProject))
})

test('teardown of a GCP project calls deleteGcpProject and resets provisionGcp', async () => {
  const run = await createBootstrapRun({ params: testParams() })
  await executeRun({ projectId: run.projectId, effects: fakeEffects(), manualSecrets: ANTHROPIC })

  const effects = fakeEffects()
  const result = await teardownBootstrapResources({ projectId: run.projectId, stepKeys: ['provisionGcp'], effects })
  assert.ok(result)
  assert.equal(result.results[0].ok, true)
  assert.ok(effects.log.includes('deleteGcpProject'))
  assert.equal(result.run.steps.find((s) => s.key === 'provisionGcp')?.status, 'pending')
})
