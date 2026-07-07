import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import Fastify, { type FastifyInstance } from 'fastify'
import { randomUUID } from 'node:crypto'
import { registerDeployRoutes } from './deploy.js'
import { connectDb, closeDb, getDb } from '../db.js'
import type { RunArgs, RunResult, RunFn } from '../provisioning/cli.js'

// T-100: every gh call the deploy routes make (workflow dispatch, run-id
// capture, run-view refresh) runs as the project's linked `githubAccount`,
// via a GH_TOKEN resolved once per request. Real Fastify + real test Mongo
// (mirror existing route tests); only `run` is injected — a fake that records
// which env each CLI call received.

const ok = (stdout = ''): RunResult => ({ code: 0, stdout, stderr: '' })
const fail = (stderr = 'boom', code = 1): RunResult => ({ code, stdout: '', stderr })

// The route module captures `run` at registration, so tests swap the handler
// behind one stable proxy.
let currentRun: RunFn = async () => fail('no handler set')
const runProxy: RunFn = (args) => currentRun(args)

function useRun(handler: (cmd: string, args: RunArgs) => RunResult): { calls: RunArgs[] } {
  const calls: RunArgs[] = []
  currentRun = async (args) => {
    calls.push(args)
    return handler(`${args.cmd} ${args.args.join(' ')}`, args)
  }
  return { calls }
}

// A dispatchable run list entry created "now" — inside captureWorkflowRun's
// since-trigger window.
const runListJson = () =>
  JSON.stringify([
    { databaseId: 7, headSha: 'headsha7', createdAt: new Date().toISOString(), url: 'https://gh/run/7', status: 'queued' },
  ])

const LINKED = randomUUID()
const UNLINKED = randomUUID()
const deployParams = {
  gcpProject: 'gcp-p',
  region: 'us-central1',
  apiServiceName: 'api',
  firebaseProject: 'fb-p',
  hostingSite: 'site',
}

let app: FastifyInstance
before(async () => {
  process.env.MONGODB_DB = 'dialocus_test_deploy'
  process.env.DIALOCUS_PROJECTS_ROOT = '/tmp/dialocus-test-deploy'
  await connectDb()
  await getDb().collection('projects').insertMany([
    { id: LINKED, slug: 'linked', githubAccount: 'work-neal', ...deployParams },
    { id: UNLINKED, slug: 'unlinked', ...deployParams },
  ])
  app = Fastify()
  registerDeployRoutes({ app, run: runProxy })
  await app.ready()
})
after(async () => {
  await getDb().collection('projects').deleteMany({ id: { $in: [LINKED, UNLINKED] } })
  await getDb().collection('deployments').deleteMany({ projectId: { $in: [LINKED, UNLINKED] } })
  await app.close()
  await closeDb()
})

test('deploy dispatch on a linked project: every gh call carries the linked GH_TOKEN', async () => {
  const { calls } = useRun((cmd) => {
    if (cmd.includes('auth token')) return ok('gho_tok\n')
    if (cmd.startsWith('git rev-parse')) return ok('localsha\n')
    if (cmd.includes('workflow run')) return ok()
    if (cmd.includes('run list')) return ok(runListJson())
    return ok()
  })

  const res = await app.inject({ method: 'POST', url: `/api/projects/${LINKED}/deploy` })
  assert.equal(res.statusCode, 200)
  assert.equal(res.json().workflowRunId, 7)

  const token = calls.filter((c) => c.args[0] === 'auth')
  assert.equal(token.length, 1, 'token resolved once per request')
  assert.deepEqual(token[0].args, ['auth', 'token', '--user', 'work-neal'])

  const ghCalls = calls.filter((c) => c.cmd === 'gh' && c.args[0] !== 'auth')
  assert.ok(ghCalls.some((c) => c.args[0] === 'workflow'), 'dispatched the workflow')
  assert.ok(ghCalls.some((c) => c.args[0] === 'run'), 'polled the run list')
  assert.ok(ghCalls.every((c) => c.env?.GH_TOKEN === 'gho_tok'), 'every gh call must carry GH_TOKEN')
})

test('deploy dispatch with no linked account: no token resolution, env carries no GH_TOKEN', async () => {
  const { calls } = useRun((cmd) => {
    if (cmd.startsWith('git rev-parse')) return ok('localsha\n')
    if (cmd.includes('run list')) return ok(runListJson())
    return ok()
  })

  const res = await app.inject({ method: 'POST', url: `/api/projects/${UNLINKED}/deploy` })
  assert.equal(res.statusCode, 200)
  assert.ok(!calls.some((c) => c.args[0] === 'auth'), 'no gh auth token call without a linked account')
  const gh = calls.filter((c) => c.cmd === 'gh')
  assert.ok(gh.length > 0)
  assert.ok(gh.every((c) => c.env?.GH_TOKEN === undefined), 'active-login behavior unchanged')
})

test('deploy dispatch fails 400 naming the login when its token cannot be resolved — nothing dispatched', async () => {
  const { calls } = useRun((cmd) => (cmd.includes('auth token') ? fail('not authed') : ok()))

  const res = await app.inject({ method: 'POST', url: `/api/projects/${LINKED}/deploy` })
  assert.equal(res.statusCode, 400)
  assert.equal(res.json().error, 'gh login work-neal not authed on this host (not authed)')
  assert.ok(!calls.some((c) => c.cmd === 'gh' && c.args[0] !== 'auth'), 'no gh call without a token')
  assert.ok(!calls.some((c) => c.cmd === 'git'), 'fails before touching the checkout')
})

// Seed one non-terminal deployment so the history read must refresh via gh.
async function seedQueuedDeployment(projectId: string): Promise<string> {
  const id = randomUUID()
  await getDb().collection('deployments').insertOne({
    id,
    projectId,
    sha: 'headsha',
    ref: 'main',
    triggeredAt: new Date().toISOString(),
    workflowRunId: 42,
    runUrl: null,
    status: 'queued',
    conclusion: null,
  })
  return id
}

test('deployments refresh polls gh run view as the linked account', async () => {
  const deploymentId = await seedQueuedDeployment(LINKED)
  const { calls } = useRun((cmd) => {
    if (cmd.includes('auth token')) return ok('gho_tok\n')
    if (cmd.includes('run view')) return ok(JSON.stringify({ status: 'completed', conclusion: 'success', url: 'https://gh/run/42' }))
    return ok()
  })

  const res = await app.inject({ method: 'GET', url: `/api/projects/${LINKED}/deployments` })
  assert.equal(res.statusCode, 200)
  const record = res.json().find((d: { id: string }) => d.id === deploymentId)
  assert.equal(record.status, 'success')

  const view = calls.find((c) => c.cmd === 'gh' && c.args[0] === 'run')
  assert.equal(view?.env?.GH_TOKEN, 'gho_tok')
  await getDb().collection('deployments').deleteMany({ id: deploymentId })
})

test('deployments refresh fails 400 naming the login when its token cannot be resolved — no gh poll', async () => {
  const deploymentId = await seedQueuedDeployment(LINKED)
  const { calls } = useRun((cmd) => (cmd.includes('auth token') ? fail('not authed') : ok()))

  const res = await app.inject({ method: 'GET', url: `/api/projects/${LINKED}/deployments` })
  assert.equal(res.statusCode, 400)
  assert.equal(res.json().error, 'gh login work-neal not authed on this host (not authed)')
  assert.ok(!calls.some((c) => c.cmd === 'gh' && c.args[0] !== 'auth'), 'no gh call without a token')
  await getDb().collection('deployments').deleteMany({ id: deploymentId })
})

test('a fully-terminal history never resolves a token — readable even with the login missing here', async () => {
  const { calls } = useRun(() => fail('should not be called'))
  const res = await app.inject({ method: 'GET', url: `/api/projects/${LINKED}/deployments` })
  assert.equal(res.statusCode, 200)
  assert.equal(calls.length, 0, 'no CLI invocation at all')
})
