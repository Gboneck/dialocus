import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { RunArgs, RunResult, RunFn } from './cli.js'
import {
  parseGcloudAccount,
  parseFirebaseAccount,
  parseGhLogin,
  parseGhScopes,
  parseAtlasAccount,
  checkAuthStatus,
} from './auth.js'
import { ensureGcpProject, listBillingAccounts, CI_SERVICE_ACCOUNT_ROLES } from './gcloud.js'
import { ensureHostingSite, hostingSiteExists, firebaseProjectExists } from './firebase.js'
import {
  buildMongoUri,
  parseClusterSrvHost,
  composeMongoUri,
  ensureAtlasDbUser,
  parseAtlasProjects,
  parseAtlasClusters,
  listAtlasProjects,
  listAtlasClusters,
  hostDbUsername,
  ensureHostAtlasDbUser,
} from './atlas.js'
import { ensureRepo, pushInitialCommit } from './github.js'

const ok = (stdout = ''): RunResult => ({ code: 0, stdout, stderr: '' })
const fail = (stderr = 'boom', code = 1): RunResult => ({ code, stdout: '', stderr })

// A fake `run` that dispatches on the joined command, plus a log of calls so a
// test can assert what was (and wasn't) invoked.
function fakeRun(handler: (cmd: string, args: RunArgs) => RunResult): { run: RunFn; calls: RunArgs[] } {
  const calls: RunArgs[] = []
  const run: RunFn = async (args) => {
    calls.push(args)
    return handler(`${args.cmd} ${args.args.join(' ')}`, args)
  }
  return { run, calls }
}

// --- auth parsers (pure) ---

test('parseGcloudAccount returns the ACTIVE account', () => {
  const stdout = JSON.stringify([
    { account: 'old@x.com', status: '' },
    { account: 'me@x.com', status: 'ACTIVE' },
  ])
  assert.equal(parseGcloudAccount(stdout), 'me@x.com')
})

test('parseGcloudAccount returns undefined when none active or malformed', () => {
  assert.equal(parseGcloudAccount(JSON.stringify([{ account: 'a@x.com', status: '' }])), undefined)
  assert.equal(parseGcloudAccount('not json'), undefined)
})

test('parseFirebaseAccount reads the email from the array shape (installed firebase-tools)', () => {
  const stdout = JSON.stringify({
    status: 'success',
    result: [{ user: { email: 'neal@lexome.com', email_verified: true }, tokens: {} }],
  })
  assert.equal(parseFirebaseAccount(stdout), 'neal@lexome.com')
})

test('parseFirebaseAccount still digs the email out of the legacy object shape', () => {
  const stdout = JSON.stringify({ status: 'success', result: { user: { email: 'me@x.com' } } })
  assert.equal(parseFirebaseAccount(stdout), 'me@x.com')
})

test('parseFirebaseAccount returns undefined for empty/malformed output', () => {
  assert.equal(parseFirebaseAccount(JSON.stringify({ result: [] })), undefined)
  assert.equal(parseFirebaseAccount(JSON.stringify({})), undefined)
  assert.equal(parseFirebaseAccount('not json'), undefined)
})

test('parseGhLogin pulls the login after "account"', () => {
  assert.equal(parseGhLogin('✓ Logged in to github.com account neal (keyring)'), 'neal')
  assert.equal(parseGhLogin('nothing here'), undefined)
})

test('parseGhScopes pulls the quoted scope list', () => {
  assert.deepEqual(
    parseGhScopes("  - Token scopes: 'admin:public_key', 'gist', 'read:org', 'repo'"),
    ['admin:public_key', 'gist', 'read:org', 'repo'],
  )
})

test('parseGhScopes returns [] when the scope line is absent', () => {
  assert.deepEqual(parseGhScopes('✓ Logged in to github.com account neal'), [])
})

test('parseGhScopes sees the workflow scope when granted', () => {
  const scopes = parseGhScopes("  - Token scopes: 'gist', 'read:org', 'repo', 'workflow'")
  assert.ok(scopes.includes('workflow'))
})

test('parseAtlasAccount pulls the identity', () => {
  assert.equal(parseAtlasAccount('Logged in as me@x.com.'), 'me@x.com')
})

// --- checkAuthStatus (injected run) ---

test('checkAuthStatus reports installed + authed + account', async () => {
  const { run } = fakeRun((cmd) => {
    if (cmd.startsWith('which')) return ok() // all installed
    if (cmd.startsWith('gcloud auth list')) return ok(JSON.stringify([{ account: 'g@x.com', status: 'ACTIVE' }]))
    if (cmd.startsWith('firebase login:list')) return ok(JSON.stringify({ result: { user: { email: 'f@x.com' } } }))
    if (cmd.startsWith('gh auth status'))
      return ok("Logged in to github.com account neal\n  - Token scopes: 'repo', 'workflow'")
    if (cmd.startsWith('atlas auth whoami')) return ok('Logged in as a@x.com.')
    return fail()
  })
  const status = await checkAuthStatus({ run })
  assert.deepEqual(status.gcloud, { installed: true, authed: true, account: 'g@x.com' })
  assert.deepEqual(status.firebase, { installed: true, authed: true, account: 'f@x.com' })
  assert.deepEqual(status.gh, {
    installed: true,
    authed: true,
    account: 'neal',
    scopes: ['repo', 'workflow'],
    hasWorkflowScope: true,
  })
  assert.deepEqual(status.atlas, { installed: true, authed: true, account: 'a@x.com' })
})

test('checkAuthStatus flags a gh token that lacks the workflow scope', async () => {
  const { run } = fakeRun((cmd) => {
    if (cmd.startsWith('which')) return ok()
    if (cmd.startsWith('gh auth status'))
      return ok("Logged in to github.com account neal\n  - Token scopes: 'gist', 'read:org', 'repo'")
    return fail()
  })
  const status = await checkAuthStatus({ run })
  assert.equal(status.gh.authed, true)
  assert.deepEqual(status.gh.scopes, ['gist', 'read:org', 'repo'])
  assert.equal(status.gh.hasWorkflowScope, false)
})

test('checkAuthStatus reports not-installed when the binary is off PATH', async () => {
  const { run } = fakeRun((cmd) => (cmd.startsWith('which') ? fail('not found') : fail()))
  const status = await checkAuthStatus({ run })
  assert.deepEqual(status.gcloud, { installed: false, authed: false })
})

test('checkAuthStatus reports installed-but-not-authed', async () => {
  const { run } = fakeRun((cmd) => {
    if (cmd.startsWith('which')) return ok()
    return fail('not logged in') // every auth check fails
  })
  const status = await checkAuthStatus({ run })
  assert.equal(status.gh.installed, true)
  assert.equal(status.gh.authed, false)
  assert.equal(status.gh.account, undefined)
})

// --- gcloud ---

test('ensureGcpProject skips create when the project already exists', async () => {
  const { run, calls } = fakeRun((cmd) => {
    if (cmd.includes('projects describe')) return ok('{}') // exists
    return ok()
  })
  const result = await ensureGcpProject({ projectId: 'p', name: 'P', billingAccountId: 'B', run })
  assert.deepEqual(result, { ok: true, created: false })
  assert.ok(!calls.some((c) => c.args.includes('create')), 'must not call projects create')
})

test('ensureGcpProject creates, links billing, enables APIs when absent', async () => {
  const seen: string[] = []
  const { run } = fakeRun((cmd) => {
    seen.push(cmd)
    if (cmd.includes('projects describe')) return fail('not found', 1) // absent
    return ok()
  })
  const result = await ensureGcpProject({ projectId: 'p', name: 'P', billingAccountId: 'B', run })
  assert.deepEqual(result, { ok: true, created: true })
  assert.ok(seen.some((c) => c.includes('projects create p')))
  assert.ok(seen.some((c) => c.includes('billing projects link p')))
  assert.ok(seen.some((c) => c.includes('services enable')))
})

test('ensureGcpProject passes the CLI stderr through on failure', async () => {
  const { run } = fakeRun((cmd) => {
    if (cmd.includes('projects describe')) return fail('', 1)
    if (cmd.includes('projects create')) return fail('billing not enabled', 1)
    return ok()
  })
  const result = await ensureGcpProject({ projectId: 'p', name: 'P', billingAccountId: 'B', run })
  assert.deepEqual(result, { ok: false, created: false, error: 'billing not enabled' })
})

test('listBillingAccounts maps id from the resource name', async () => {
  const { run } = fakeRun(() =>
    ok(JSON.stringify([{ name: 'billingAccounts/0X0X-0X0X-0X0X', displayName: 'My Billing', open: true }])),
  )
  const result = await listBillingAccounts({ run })
  assert.deepEqual(result, { ok: true, accounts: [{ id: '0X0X-0X0X-0X0X', name: 'My Billing', open: true }] })
})

test('CI_SERVICE_ACCOUNT_ROLES matches the deploy needs', () => {
  assert.deepEqual([...CI_SERVICE_ACCOUNT_ROLES], [
    'roles/run.admin',
    'roles/iam.serviceAccountUser',
    'roles/cloudbuild.builds.editor',
    'roles/artifactregistry.admin',
    'roles/firebase.admin',
  ])
})

// --- firebase ---

test('firebaseProjectExists / hostingSiteExists decide from list output', () => {
  const projects = JSON.stringify({ result: [{ projectId: 'p' }] })
  assert.equal(firebaseProjectExists({ stdout: projects, gcpProjectId: 'p' }), true)
  assert.equal(firebaseProjectExists({ stdout: projects, gcpProjectId: 'other' }), false)

  const sites = JSON.stringify({ result: { sites: [{ name: 'projects/p/sites/my-site' }] } })
  assert.equal(hostingSiteExists({ stdout: sites, siteId: 'my-site' }), true)
  assert.equal(hostingSiteExists({ stdout: sites, siteId: 'nope' }), false)
})

test('ensureHostingSite skips create when the site exists', async () => {
  const { run, calls } = fakeRun((cmd) => {
    if (cmd.includes('hosting:sites:list')) return ok(JSON.stringify({ result: { sites: [{ name: 'projects/p/sites/s' }] } }))
    return ok()
  })
  const result = await ensureHostingSite({ firebaseProjectId: 'p', siteId: 's', run })
  assert.deepEqual(result, { ok: true, created: false })
  assert.ok(!calls.some((c) => c.args.includes('hosting:sites:create')))
})

// --- atlas ---

test('buildMongoUri percent-encodes credentials', () => {
  const uri = buildMongoUri({ srvHost: 'cl.abc.mongodb.net', username: 'u@v', password: 'p/@:s', dbName: 'app' })
  assert.equal(uri, 'mongodb+srv://u%40v:p%2F%40%3As@cl.abc.mongodb.net/app?retryWrites=true&w=majority')
})

test('parseClusterSrvHost strips the scheme', () => {
  const stdout = JSON.stringify({ connectionStrings: { standardSrv: 'mongodb+srv://cl.abc.mongodb.net' } })
  assert.equal(parseClusterSrvHost(stdout), 'cl.abc.mongodb.net')
  assert.equal(parseClusterSrvHost('{}'), undefined)
})

test('composeMongoUri resolves host then assembles the uri', async () => {
  const { run } = fakeRun(() =>
    ok(JSON.stringify({ connectionStrings: { standardSrv: 'mongodb+srv://cl.abc.mongodb.net' } })),
  )
  const result = await composeMongoUri({
    clusterName: 'cl', username: 'u', password: 'p', atlasProjectId: 'a', dbName: 'app', run,
  })
  assert.deepEqual(result, { ok: true, uri: 'mongodb+srv://u:p@cl.abc.mongodb.net/app?retryWrites=true&w=majority' })
})

test('composeMongoUri surfaces the atlas error when the cluster describe fails', async () => {
  const { run } = fakeRun(() => fail('cluster not found', 1))
  const result = await composeMongoUri({
    clusterName: 'cl', username: 'u', password: 'p', atlasProjectId: 'a', dbName: 'app', run,
  })
  assert.deepEqual(result, { ok: false, error: 'cluster not found' })
})

test('ensureAtlasDbUser feeds the password via stdin, never argv', async () => {
  let createCall: RunArgs | undefined
  const { run } = fakeRun((cmd, args) => {
    if (cmd.includes('dbusers list')) return ok('[]') // absent
    if (cmd.includes('dbusers create')) { createCall = args; return ok() }
    return ok()
  })
  const result = await ensureAtlasDbUser({
    atlasProjectId: 'a', clusterName: 'cl', username: 'u', password: 'sup3r-secret', run,
  })
  assert.deepEqual(result, { ok: true, created: true })
  assert.equal(createCall?.input, 'sup3r-secret\n')
  assert.ok(!createCall?.args.includes('sup3r-secret'), 'password must not be in argv')
})

test('parseAtlasProjects maps id + name from results, [] for empty, undefined for malformed', () => {
  const stdout = JSON.stringify({
    results: [
      { id: '64a1', name: 'Project A', orgId: 'org1', clusterCount: 2 },
      { id: '64a2', name: 'Project B', orgId: 'org1', clusterCount: 0 },
    ],
  })
  assert.deepEqual(parseAtlasProjects(stdout), [
    { id: '64a1', name: 'Project A' },
    { id: '64a2', name: 'Project B' },
  ])
  assert.deepEqual(parseAtlasProjects(JSON.stringify({ results: [] })), [])
  assert.equal(parseAtlasProjects('not json'), undefined)
})

test('parseAtlasClusters maps name from results, [] for empty, undefined for malformed', () => {
  const stdout = JSON.stringify({
    results: [
      { name: 'Cluster0', id: 'c0', connectionStrings: { standardSrv: 'mongodb+srv://c0.abc.mongodb.net' } },
      { name: 'Cluster1', id: 'c1' },
    ],
  })
  assert.deepEqual(parseAtlasClusters(stdout), [{ name: 'Cluster0' }, { name: 'Cluster1' }])
  assert.deepEqual(parseAtlasClusters(JSON.stringify({ results: [] })), [])
  assert.equal(parseAtlasClusters('not json'), undefined)
})

test('listAtlasProjects returns ok:false with the CLI error when atlas is not authed', async () => {
  const { run } = fakeRun(() => fail('You are not authenticated', 1))
  const result = await listAtlasProjects({ run })
  assert.deepEqual(result, { ok: false, projects: [], error: 'You are not authenticated' })
})

test('listAtlasProjects maps the project list on success', async () => {
  const { run } = fakeRun(() => ok(JSON.stringify({ results: [{ id: '64a1', name: 'Project A' }] })))
  const result = await listAtlasProjects({ run })
  assert.deepEqual(result, { ok: true, projects: [{ id: '64a1', name: 'Project A' }] })
})

test('listAtlasClusters scopes to the project and maps cluster names', async () => {
  let listCall: RunArgs | undefined
  const { run } = fakeRun((cmd, args) => {
    if (cmd.includes('clusters list')) { listCall = args; return ok(JSON.stringify({ results: [{ name: 'Cluster0' }] })) }
    return fail()
  })
  const result = await listAtlasClusters({ projectId: '64a1', run })
  assert.deepEqual(result, { ok: true, clusters: [{ name: 'Cluster0' }] })
  assert.ok(listCall?.args.includes('--projectId') && listCall?.args.includes('64a1'))
})

// --- github ---

test('ensureRepo skips create but still normalizes origin to HTTPS when the repo is viewable', async () => {
  const { run, calls } = fakeRun(() => ok())
  const result = await ensureRepo({ name: 'me/app', directory: '/tmp/app', visibility: 'private', run })
  assert.deepEqual(result, { ok: true, created: false, ownerRepo: 'me/app' })
  assert.ok(!calls.some((c) => c.args.includes('create')))
  // origin is pinned to the HTTPS URL even on the exists branch (resume case).
  const setUrl = calls.find((c) => c.cmd === 'git' && c.args.includes('set-url'))
  assert.ok(setUrl?.args.includes('https://github.com/me/app.git'))
  assert.ok(!calls.some((c) => c.args.some((a) => a.startsWith('git@github.com:'))))
})

test('ensureRepo (create branch, bare name) wires origin to the authed owner over HTTPS', async () => {
  const { run, calls } = fakeRun((cmd) => {
    if (cmd.includes('repo view')) return fail('not found', 1)
    if (cmd.includes('api user')) return ok('nealfwilliams\n')
    return ok()
  })
  const result = await ensureRepo({ name: 'lexome-kids', directory: '/tmp/app', visibility: 'private', run })
  assert.deepEqual(result, { ok: true, created: true, ownerRepo: 'nealfwilliams/lexome-kids' })
  const setUrl = calls.find((c) => c.cmd === 'git' && c.args.includes('set-url'))
  assert.ok(setUrl?.args.includes('https://github.com/nealfwilliams/lexome-kids.git'))
  assert.ok(!calls.some((c) => c.args.some((a) => a.startsWith('git@github.com:'))))
})

test('ensureRepo falls back to `remote add` when origin does not exist yet', async () => {
  const seen: string[] = []
  const { run } = fakeRun((cmd) => {
    seen.push(cmd)
    if (cmd.includes('repo view')) return fail('not found', 1)
    if (cmd.includes('remote set-url')) return fail('No such remote', 2)
    return ok()
  })
  const result = await ensureRepo({ name: 'me/app', directory: '/tmp/app', visibility: 'private', run })
  assert.deepEqual(result, { ok: true, created: true, ownerRepo: 'me/app' })
  assert.ok(seen.some((c) => c.includes('remote add origin https://github.com/me/app.git')))
})

test('pushInitialCommit is a no-op when an upstream already exists', async () => {
  const { run, calls } = fakeRun((cmd) => (cmd.includes('@{upstream}') ? ok('origin/main') : ok()))
  const result = await pushInitialCommit({ directory: '/tmp/app', ref: 'main', run })
  assert.deepEqual(result, { ok: true, pushed: false })
  assert.ok(!calls.some((c) => c.args.includes('push')))
})

test('pushInitialCommit commits then pushes a fresh tree', async () => {
  const seen: string[] = []
  const { run } = fakeRun((cmd) => {
    seen.push(cmd)
    if (cmd.includes('@{upstream}')) return fail('no upstream', 128)
    if (cmd.includes('rev-parse --verify HEAD')) return fail('no head', 128)
    return ok()
  })
  const result = await pushInitialCommit({ directory: '/tmp/app', ref: 'main', run })
  assert.deepEqual(result, { ok: true, pushed: true })
  assert.ok(seen.some((c) => c.includes('add -A')))
  assert.ok(seen.some((c) => c.includes('commit -m Initial commit')))
  assert.ok(seen.some((c) => c.includes('push -u origin main')))
})

// --- per-host atlas db user (T-088) ---

test('hostDbUsername sanitizes the hostname to a stable, valid Atlas username', () => {
  assert.equal(hostDbUsername({ hostname: 'Neal-MBP.local' }), 'dialocus-host-neal-mbp-local')
  assert.equal(hostDbUsername({ hostname: 'localhost' }), 'dialocus-host-localhost')
  // Uppercase, dots, and other punctuation collapse to single hyphens; ends trimmed.
  assert.equal(hostDbUsername({ hostname: '__Android.16__' }), 'dialocus-host-android-16')
  // All-invalid host degrades to a stable placeholder rather than a bare prefix.
  assert.equal(hostDbUsername({ hostname: '!!!' }), 'dialocus-host-unknown')
  // Length-bounded host part, with no trailing hyphen left by the cut.
  const long = hostDbUsername({ hostname: 'a'.repeat(80) })
  assert.ok(long.length <= `dialocus-host-${'a'.repeat(40)}`.length)
  assert.ok(!long.endsWith('-'))
  // Stable across runs — same hostname in, same username out.
  assert.equal(hostDbUsername({ hostname: 'box-1' }), hostDbUsername({ hostname: 'box-1' }))
})

test('ensureHostAtlasDbUser creates the user when absent, password via stdin', async () => {
  let createCall: RunArgs | undefined
  const { run } = fakeRun((cmd, args) => {
    if (cmd.includes('dbusers list')) return ok('[]') // absent
    if (cmd.includes('dbusers create')) { createCall = args; return ok() }
    return fail('unexpected call')
  })
  const result = await ensureHostAtlasDbUser({
    atlasProjectId: 'a', clusterName: 'cl', username: 'dialocus-host-box', password: 'sup3r-secret', run,
  })
  assert.deepEqual(result, { ok: true, created: true })
  assert.equal(createCall?.input, 'sup3r-secret\n')
  assert.ok(!createCall?.args.includes('sup3r-secret'), 'password must not be in argv')
})

test('ensureHostAtlasDbUser updates the password when the host user already exists', async () => {
  let updateCall: RunArgs | undefined
  const { run } = fakeRun((cmd, args) => {
    if (cmd.includes('dbusers list')) return ok(JSON.stringify([{ username: 'dialocus-host-box' }])) // present
    if (cmd.includes('dbusers update')) { updateCall = args; return ok() }
    return fail('must not create when the user exists')
  })
  const result = await ensureHostAtlasDbUser({
    atlasProjectId: 'a', clusterName: 'cl', username: 'dialocus-host-box', password: 'rotated-pw', run,
  })
  assert.deepEqual(result, { ok: true, created: false })
  assert.ok(updateCall?.args.includes('update'))
  assert.equal(updateCall?.input, 'rotated-pw\n')
  assert.ok(!updateCall?.args.includes('rotated-pw'), 'password must not be in argv')
})

test('ensureHostAtlasDbUser surfaces the CLI error on a non-zero exit', async () => {
  const { run } = fakeRun((cmd) => {
    if (cmd.includes('dbusers list')) return ok('[]')
    return fail('atlas create denied', 1)
  })
  const result = await ensureHostAtlasDbUser({
    atlasProjectId: 'a', clusterName: 'cl', username: 'dialocus-host-box', password: 'pw', run,
  })
  assert.deepEqual(result, { ok: false, created: false, error: 'atlas create denied' })
})
