import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { rm } from 'node:fs/promises'
import type { RunArgs, RunResult, RunFn } from './provisioning/cli.js'
import { cloneProject, pullProject, commitAndPush } from './git-ops.js'

// T-100: the network ops (clone / pull / push) run as the project's linked
// `githubAccount` — its token resolved once and passed as GH_TOKEN in env so
// `gh auth git-credential` authenticates git as that login. No account →
// today's behavior (no token resolution, active login). A login that isn't
// authed on this host fails cleanly, naming the login, before any git call.

const ok = (stdout = ''): RunResult => ({ code: 0, stdout, stderr: '' })
const fail = (stderr = 'boom', code = 1): RunResult => ({ code, stdout: '', stderr })

// A fake `run` that dispatches on the joined command and logs every call —
// same shape as provisioning.test.ts's.
function fakeRun(handler: (cmd: string, args: RunArgs) => RunResult): { run: RunFn; calls: RunArgs[] } {
  const calls: RunArgs[] = []
  const run: RunFn = async (args) => {
    calls.push(args)
    return handler(`${args.cmd} ${args.args.join(' ')}`, args)
  }
  return { run, calls }
}

// cloneProject checks/creates real directories — point it at a throwaway tmp path.
const TEST_ROOT = join(tmpdir(), 'dialocus-test-git-ops')
const CLONE_DIR = join(TEST_ROOT, 'proj')
after(async () => {
  await rm(TEST_ROOT, { recursive: true, force: true })
})

test('cloneProject with a linked account resolves its token and clones with GH_TOKEN in env', async () => {
  const { run, calls } = fakeRun((cmd) => (cmd.includes('auth token') ? ok('gho_tok\n') : ok()))
  const result = await cloneProject({ ownerRepo: 'work-neal/app', dir: CLONE_DIR, githubAccount: 'work-neal', run })

  assert.deepEqual(result, { ok: true })
  const token = calls.find((c) => c.cmd === 'gh')
  assert.deepEqual(token?.args, ['auth', 'token', '--user', 'work-neal'])
  const clone = calls.find((c) => c.cmd === 'git')
  assert.equal(clone?.env?.GH_TOKEN, 'gho_tok')
  assert.ok(!clone?.args.includes('gho_tok'), 'token must never be in argv')
})

test('cloneProject without a linked account resolves no token and passes none', async () => {
  const { run, calls } = fakeRun(() => ok())
  const result = await cloneProject({ ownerRepo: 'work-neal/app', dir: CLONE_DIR, run })

  assert.deepEqual(result, { ok: true })
  assert.ok(!calls.some((c) => c.cmd === 'gh'), 'no token resolution without an account')
  assert.equal(calls.find((c) => c.cmd === 'git')?.env?.GH_TOKEN, undefined)
})

test('cloneProject fails cleanly, naming the login, when its token cannot be resolved — no git call', async () => {
  const { run, calls } = fakeRun((cmd) => (cmd.includes('auth token') ? fail('not authed') : ok()))
  const result = await cloneProject({ ownerRepo: 'work-neal/app', dir: CLONE_DIR, githubAccount: 'gone', run })

  assert.deepEqual(result, { ok: false, error: 'gh login gone not authed on this host (not authed)' })
  assert.ok(!calls.some((c) => c.cmd === 'git'), 'must not clone without an identity')
})

test('pullProject threads GH_TOKEN into git pull when a linked account is set', async () => {
  const { run, calls } = fakeRun((cmd) => (cmd.includes('auth token') ? ok('gho_tok\n') : ok()))
  const result = await pullProject({ dir: '/repo', githubAccount: 'work-neal', run })

  assert.deepEqual(result, { ok: true })
  const pull = calls.find((c) => c.cmd === 'git')
  assert.ok(pull?.args.includes('pull'))
  assert.equal(pull?.env?.GH_TOKEN, 'gho_tok')
})

test('pullProject without a linked account is unchanged: no gh call, no token in env', async () => {
  const { run, calls } = fakeRun(() => ok())
  await pullProject({ dir: '/repo', run })
  assert.ok(!calls.some((c) => c.cmd === 'gh'))
  assert.equal(calls.find((c) => c.cmd === 'git')?.env?.GH_TOKEN, undefined)
})

test('pullProject fails cleanly, naming the login, when its token cannot be resolved — no git call', async () => {
  const { run, calls } = fakeRun((cmd) => (cmd.includes('auth token') ? fail('not authed') : ok()))
  const result = await pullProject({ dir: '/repo', githubAccount: 'gone', run })
  assert.deepEqual(result, { ok: false, error: 'gh login gone not authed on this host (not authed)' })
  assert.ok(!calls.some((c) => c.cmd === 'git'), 'must not pull without an identity')
})

test('commitAndPush pushes with GH_TOKEN in env; the local add/commit calls carry none', async () => {
  const pushes: RunArgs[] = []
  const { run, calls } = fakeRun((cmd, args) => {
    if (cmd.includes('auth token')) return ok('gho_tok\n')
    if (cmd.includes('@{u}')) return fail('no upstream', 128)
    if (cmd.includes('push')) { pushes.push(args); return ok() }
    return ok()
  })
  const result = await commitAndPush({ dir: '/repo', message: 'msg', githubAccount: 'work-neal', run })

  assert.deepEqual(result, { ok: true, committed: true, pushed: true })
  assert.equal(pushes.length, 1)
  assert.equal(pushes[0].env?.GH_TOKEN, 'gho_tok')
  const local = calls.filter((c) => c.cmd === 'git' && !c.args.includes('push'))
  assert.ok(local.every((c) => c.env?.GH_TOKEN === undefined), 'local git ops need no token')
})

test('commitAndPush fails before staging anything when the linked token cannot be resolved', async () => {
  const { run, calls } = fakeRun((cmd) => (cmd.includes('auth token') ? fail('not authed') : ok()))
  const result = await commitAndPush({ dir: '/repo', message: 'msg', githubAccount: 'gone', run })

  assert.deepEqual(result, {
    ok: false,
    committed: false,
    pushed: false,
    error: 'gh login gone not authed on this host (not authed)',
  })
  assert.ok(!calls.some((c) => c.cmd === 'git'), 'working tree must be untouched')
})
