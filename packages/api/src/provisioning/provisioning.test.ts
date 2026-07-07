import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { RunArgs, RunResult, RunFn } from './cli.js'
import {
  parseGcloudAccount,
  parseGcloudAccounts,
  parseFirebaseAccount,
  parseFirebaseAccounts,
  parseGhLogin,
  parseGhScopes,
  parseGhAccounts,
  parseAtlasAccount,
  parseAtlasProfiles,
  checkAuthStatus,
} from './auth.js'
import { ensureGcpProject, listBillingAccounts, createServiceAccountKey, CI_SERVICE_ACCOUNT_ROLES } from './gcloud.js'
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
import { ensureRepo, pushInitialCommit, resolveGhEnv } from './github.js'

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

// --- multi-account parsers (T-097) ---

test('parseGcloudAccounts returns every login plus the active one', () => {
  const stdout = JSON.stringify([
    { account: 'work@corp.com', status: '' },
    { account: 'me@gmail.com', status: 'ACTIVE' },
    { account: 'team@other.com', status: '' },
  ])
  assert.deepEqual(parseGcloudAccounts(stdout), {
    accounts: ['work@corp.com', 'me@gmail.com', 'team@other.com'],
    active: 'me@gmail.com',
  })
  assert.deepEqual(parseGcloudAccounts('not json'), { accounts: [] })
})

test('parseFirebaseAccounts returns every email from the array shape', () => {
  const stdout = JSON.stringify({
    status: 'success',
    result: [
      { user: { email: 'work@corp.com' }, tokens: {} },
      { user: { email: 'me@gmail.com' }, tokens: {} },
    ],
  })
  assert.deepEqual(parseFirebaseAccounts(stdout), ['work@corp.com', 'me@gmail.com'])
})

test('parseFirebaseAccounts returns every email from the legacy object shape', () => {
  const withAll = JSON.stringify({
    result: { user: { email: 'me@x.com' }, allAccounts: [{ user: { email: 'me@x.com' } }, { user: { email: 'two@x.com' } }] },
  })
  assert.deepEqual(parseFirebaseAccounts(withAll), ['me@x.com', 'two@x.com'])
  // No allAccounts — the single user is all we know about.
  const userOnly = JSON.stringify({ result: { user: { email: 'me@x.com' } } })
  assert.deepEqual(parseFirebaseAccounts(userOnly), ['me@x.com'])
  assert.deepEqual(parseFirebaseAccounts('not json'), [])
})

test('parseGhAccounts splits per-account blocks with their own scopes and active flag', () => {
  const output = [
    'github.com',
    '  ✓ Logged in to github.com account nealfwilliams (keyring)',
    '  - Active account: true',
    '  - Git operations protocol: https',
    "  - Token scopes: 'gist', 'read:org', 'repo', 'workflow'",
    '',
    '  ✓ Logged in to github.com account work-neal (keyring)',
    '  - Active account: false',
    "  - Token scopes: 'repo'",
  ].join('\n')
  assert.deepEqual(parseGhAccounts(output), [
    { login: 'nealfwilliams', active: true, scopes: ['gist', 'read:org', 'repo', 'workflow'], hasWorkflowScope: true },
    { login: 'work-neal', active: false, scopes: ['repo'], hasWorkflowScope: false },
  ])
  assert.deepEqual(parseGhAccounts('nothing here'), [])
})

test('parseAtlasProfiles accepts the JSON array and the plaintext table', () => {
  // With `output = json` configured (or --output json), config ls prints a JSON array.
  assert.deepEqual(parseAtlasProfiles('[\n  "default",\n  "work"\n]'), ['default', 'work'])
  // Plaintext: a PROFILE NAME header then one name per line.
  assert.deepEqual(parseAtlasProfiles('PROFILE NAME\ndefault\nwork\n'), ['default', 'work'])
  assert.deepEqual(parseAtlasProfiles(''), [])
})

// --- checkAuthStatus (injected run) ---

test('checkAuthStatus reports installed + authed + account + every login', async () => {
  const { run } = fakeRun((cmd) => {
    if (cmd.startsWith('which')) return ok() // all installed
    if (cmd.startsWith('gcloud auth list'))
      return ok(JSON.stringify([{ account: 'g@x.com', status: 'ACTIVE' }, { account: 'g2@x.com', status: '' }]))
    if (cmd.startsWith('firebase login:list')) return ok(JSON.stringify({ result: { user: { email: 'f@x.com' } } }))
    if (cmd.startsWith('gh auth status'))
      return ok("Logged in to github.com account neal\n  - Active account: true\n  - Token scopes: 'repo', 'workflow'")
    if (cmd.startsWith('atlas auth whoami')) return ok('Logged in as a@x.com.')
    if (cmd.startsWith('atlas config ls')) return ok('["default", "work"]')
    return fail()
  })
  const status = await checkAuthStatus({ run })
  assert.deepEqual(status.gcloud, { installed: true, authed: true, account: 'g@x.com', accounts: ['g@x.com', 'g2@x.com'] })
  assert.deepEqual(status.firebase, { installed: true, authed: true, account: 'f@x.com', accounts: ['f@x.com'] })
  assert.deepEqual(status.gh, {
    installed: true,
    authed: true,
    account: 'neal',
    accounts: ['neal'],
    accountDetails: [{ login: 'neal', active: true, scopes: ['repo', 'workflow'], hasWorkflowScope: true }],
    scopes: ['repo', 'workflow'],
    hasWorkflowScope: true,
  })
  // Atlas: `account` is the whoami identity; `accounts` are the PROFILE names.
  assert.deepEqual(status.atlas, { installed: true, authed: true, account: 'a@x.com', accounts: ['default', 'work'] })
})

test('checkAuthStatus gh scopes reflect the ACTIVE account when several are logged in', async () => {
  const { run } = fakeRun((cmd) => {
    if (cmd.startsWith('which')) return ok()
    if (cmd.startsWith('gh auth status'))
      return ok(
        [
          '  ✓ Logged in to github.com account no-workflow (keyring)',
          '  - Active account: false',
          "  - Token scopes: 'repo'",
          '  ✓ Logged in to github.com account neal (keyring)',
          '  - Active account: true',
          "  - Token scopes: 'repo', 'workflow'",
        ].join('\n'),
      )
    return fail()
  })
  const status = await checkAuthStatus({ run })
  assert.equal(status.gh.account, 'neal')
  assert.deepEqual(status.gh.accounts, ['no-workflow', 'neal'])
  assert.equal(status.gh.hasWorkflowScope, true)
  assert.equal(status.gh.accountDetails.find((a) => a.login === 'no-workflow')?.hasWorkflowScope, false)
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
  assert.deepEqual(status.gcloud, { installed: false, authed: false, accounts: [] })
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

// --- identity threading (T-097) ---

// Every gcloud/firebase call under a chosen identity carries the per-command
// flag; the flag is absent when no identity is chosen (implicit-active).
test('ensureGcpProject passes --account on every gcloud call when set, never when absent', async () => {
  const withAccount = fakeRun((cmd) => (cmd.includes('projects describe') ? fail('absent', 1) : ok()))
  await ensureGcpProject({ projectId: 'p', name: 'P', billingAccountId: 'B', account: 'me@x.com', run: withAccount.run })
  for (const call of withAccount.calls) {
    const at = call.args.indexOf('--account')
    assert.notEqual(at, -1, `--account missing from: gcloud ${call.args.join(' ')}`)
    assert.equal(call.args[at + 1], 'me@x.com')
  }

  const without = fakeRun(() => ok('{}'))
  await ensureGcpProject({ projectId: 'p', name: 'P', billingAccountId: 'B', run: without.run })
  assert.ok(without.calls.every((c) => !c.args.includes('--account')))
})

test('createServiceAccountKey mints the key as the chosen account', async () => {
  const { run, calls } = fakeRun(() => ok('{"key":"json"}'))
  const result = await createServiceAccountKey({ projectId: 'p', serviceAccountId: 'ci', account: 'me@x.com', run })
  assert.equal(result.ok, true)
  assert.ok(calls.every((c) => c.args.includes('--account') && c.args.includes('me@x.com')))
})

test('listBillingAccounts lists the chosen account\'s billing accounts', async () => {
  const { run, calls } = fakeRun(() => ok('[]'))
  await listBillingAccounts({ account: 'me@x.com', run })
  assert.ok(calls[0].args.includes('--account') && calls[0].args.includes('me@x.com'))
})

test('ensureHostingSite passes --account to firebase when set, never when absent', async () => {
  const withAccount = fakeRun((cmd) => (cmd.includes('hosting:sites:list') ? ok('{}') : ok()))
  await ensureHostingSite({ firebaseProjectId: 'p', siteId: 's', account: 'me@x.com', run: withAccount.run })
  assert.ok(withAccount.calls.every((c) => c.args.includes('--account') && c.args.includes('me@x.com')))

  const without = fakeRun(() => ok('{}'))
  await ensureHostingSite({ firebaseProjectId: 'p', siteId: 's', run: without.run })
  assert.ok(without.calls.every((c) => !c.args.includes('--account')))
})

test('atlas primitives pass --profile when set, never when absent', async () => {
  const withProfile = fakeRun((cmd) => (cmd.includes('dbusers list') ? ok('[]') : ok()))
  await ensureAtlasDbUser({
    atlasProjectId: 'a', clusterName: 'cl', username: 'u', password: 'pw', profile: 'work', run: withProfile.run,
  })
  assert.ok(withProfile.calls.every((c) => c.args.includes('--profile') && c.args.includes('work')))

  const list = fakeRun(() => ok(JSON.stringify({ results: [] })))
  await listAtlasProjects({ profile: 'work', run: list.run })
  await listAtlasClusters({ projectId: 'a', profile: 'work', run: list.run })
  assert.ok(list.calls.every((c) => c.args.includes('--profile') && c.args.includes('work')))

  const without = fakeRun((cmd) => (cmd.includes('dbusers list') ? ok('[]') : ok()))
  await ensureAtlasDbUser({ atlasProjectId: 'a', clusterName: 'cl', username: 'u', password: 'pw', run: without.run })
  assert.ok(without.calls.every((c) => !c.args.includes('--profile')))
})

test('resolveGhEnv: no account → empty env; account → GH_TOKEN from gh auth token', async () => {
  const none = await resolveGhEnv({})
  assert.deepEqual(none, { ok: true, env: {} })

  const { run, calls } = fakeRun(() => ok('gho_abc123\n'))
  const resolved = await resolveGhEnv({ account: 'work-neal', run })
  assert.deepEqual(resolved, { ok: true, env: { GH_TOKEN: 'gho_abc123' } })
  assert.deepEqual(calls[0].args, ['auth', 'token', '--user', 'work-neal'])
  assert.ok(!calls[0].args.includes('gho_abc123'), 'token must never be in argv')
})

test('resolveGhEnv surfaces a token-resolution failure as ok:false naming the login, never throws', async () => {
  const { run } = fakeRun(() => fail('no oauth token found for work-neal', 1))
  const result = await resolveGhEnv({ account: 'work-neal', run })
  assert.deepEqual(result, {
    ok: false,
    error: 'gh login work-neal not authed on this host (no oauth token found for work-neal)',
  })
})

test('ensureRepo runs every gh call with the chosen account\'s GH_TOKEN in env', async () => {
  const { run, calls } = fakeRun((cmd) => {
    if (cmd.includes('auth token')) return ok('gho_abc123\n')
    if (cmd.includes('repo view')) return fail('not found', 1)
    if (cmd.includes('api user')) return ok('work-neal\n')
    return ok()
  })
  const result = await ensureRepo({ name: 'app', directory: '/tmp/app', visibility: 'private', account: 'work-neal', run })
  assert.deepEqual(result, { ok: true, created: true, ownerRepo: 'work-neal/app' })
  const ghCalls = calls.filter((c) => c.cmd === 'gh' && !c.args.includes('token'))
  assert.ok(ghCalls.length >= 3, 'expected view, create, and api user calls')
  assert.ok(ghCalls.every((c) => c.env?.GH_TOKEN === 'gho_abc123'), 'every gh call must carry GH_TOKEN')
})

test('ensureRepo fails cleanly when the chosen account\'s token cannot be resolved', async () => {
  const { run, calls } = fakeRun((cmd) => (cmd.includes('auth token') ? fail('not authed', 1) : ok()))
  const result = await ensureRepo({ name: 'app', directory: '/tmp/app', visibility: 'private', account: 'gone', run })
  assert.deepEqual(result, { ok: false, created: false, error: 'gh login gone not authed on this host (not authed)' })
  assert.ok(!calls.some((c) => c.args.includes('view')), 'must not touch the repo without an identity')
})

test('pushInitialCommit pushes with GH_TOKEN in env so git authenticates as the chosen account', async () => {
  let push: RunArgs | undefined
  const { run } = fakeRun((cmd, args) => {
    if (cmd.includes('auth token')) return ok('gho_abc123\n')
    if (cmd.includes('@{upstream}')) return fail('no upstream', 128)
    if (cmd.includes('rev-parse --verify HEAD')) return ok() // commit exists
    if (cmd.includes('push')) { push = args; return ok() }
    return ok()
  })
  const result = await pushInitialCommit({ directory: '/tmp/app', ref: 'main', account: 'work-neal', run })
  assert.deepEqual(result, { ok: true, pushed: true })
  assert.equal(push?.env?.GH_TOKEN, 'gho_abc123')
})

test('pushInitialCommit without an account passes no GH_TOKEN (active login)', async () => {
  let push: RunArgs | undefined
  const { run, calls } = fakeRun((cmd, args) => {
    if (cmd.includes('@{upstream}')) return fail('no upstream', 128)
    if (cmd.includes('push')) { push = args; return ok() }
    return ok()
  })
  await pushInitialCommit({ directory: '/tmp/app', ref: 'main', run })
  assert.equal(push?.env?.GH_TOKEN, undefined)
  assert.ok(!calls.some((c) => c.cmd === 'gh'), 'no token resolution without an account')
})
