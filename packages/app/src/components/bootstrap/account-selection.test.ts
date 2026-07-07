import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { AuthStatus } from '../../api.js'
import type { BootstrapParams } from '@dialocus/shared'
import {
  EMPTY_ACCOUNT_SELECTIONS,
  firebaseAccountFor,
  mergeAccountsIntoParams,
  selectedGhAccount,
  withAccountPick,
  withDefaultAccounts,
} from './account-selection.js'

// A multi-account host: three gcloud logins (work active), two firebase logins
// that overlap gcloud on both emails, two gh logins where only the INACTIVE one
// holds `workflow`, and two atlas profiles.
const AUTH: AuthStatus = {
  gcloud: {
    installed: true,
    authed: true,
    account: 'work@example.com',
    accounts: ['work@example.com', 'personal@example.com', 'ops@example.com'],
  },
  firebase: {
    installed: true,
    authed: true,
    account: 'personal@example.com',
    accounts: ['work@example.com', 'personal@example.com'],
  },
  gh: {
    installed: true,
    authed: true,
    account: 'work-gh',
    accounts: ['work-gh', 'personal-gh'],
    scopes: ['repo'],
    hasWorkflowScope: false,
    accountDetails: [
      { login: 'work-gh', active: true, scopes: ['repo'], hasWorkflowScope: false },
      { login: 'personal-gh', active: false, scopes: ['repo', 'workflow'], hasWorkflowScope: true },
    ],
  },
  atlas: { installed: true, authed: true, account: 'default', accounts: ['default', 'staging'] },
}

test('defaults: gcloud → active, firebase follows gcloud, gh → active login, atlas → active profile', () => {
  const defaults = withDefaultAccounts({ selections: EMPTY_ACCOUNT_SELECTIONS, auth: AUTH })
  assert.equal(defaults.gcloud, 'work@example.com')
  // active firebase is personal@, but the gcloud email is also a firebase login — follow it
  assert.equal(defaults.firebase, 'work@example.com')
  assert.equal(defaults.github, 'work-gh')
  assert.equal(defaults.atlasProfile, 'default')
  assert.equal(defaults.firebaseHandPicked, false)
})

test('defaults: atlas falls back to the first profile when none is marked active (real CLI shape)', () => {
  const auth: AuthStatus = { ...AUTH, atlas: { installed: true, authed: true, accounts: ['default', 'staging'] } }
  const defaults = withDefaultAccounts({ selections: EMPTY_ACCOUNT_SELECTIONS, auth })
  assert.equal(defaults.atlasProfile, 'default')
})

test('defaults: firebase falls back to its active account when the gcloud email is not a firebase login', () => {
  const auth: AuthStatus = { ...AUTH, gcloud: { ...AUTH.gcloud, account: 'ops@example.com' } }
  const defaults = withDefaultAccounts({ selections: EMPTY_ACCOUNT_SELECTIONS, auth })
  assert.equal(defaults.firebase, 'personal@example.com')
})

test('defaults never clobber a valid explicit pick on refetch, and are a no-op (same reference) when settled', () => {
  const picked = withAccountPick({
    selections: withDefaultAccounts({ selections: EMPTY_ACCOUNT_SELECTIONS, auth: AUTH }),
    key: 'gcloud',
    value: 'personal@example.com',
    auth: AUTH,
  })
  const refetched = withDefaultAccounts({ selections: picked, auth: AUTH })
  assert.equal(refetched, picked) // same reference — nothing to change
  assert.equal(refetched.gcloud, 'personal@example.com')
})

test('defaults replace a stale persisted pick whose login no longer exists on the host', () => {
  const stale = { ...EMPTY_ACCOUNT_SELECTIONS, gcloud: 'gone@example.com', firebaseHandPicked: false }
  const defaults = withDefaultAccounts({ selections: stale, auth: AUTH })
  assert.equal(defaults.gcloud, 'work@example.com')
})

test('picking gcloud drags an untouched firebase pick along when the email is a firebase login', () => {
  const start = withDefaultAccounts({ selections: EMPTY_ACCOUNT_SELECTIONS, auth: AUTH })
  const picked = withAccountPick({ selections: start, key: 'gcloud', value: 'personal@example.com', auth: AUTH })
  assert.equal(picked.firebase, 'personal@example.com')
  // an email with no firebase login → firebase falls back to its active account
  const opsPicked = withAccountPick({ selections: start, key: 'gcloud', value: 'ops@example.com', auth: AUTH })
  assert.equal(opsPicked.firebase, 'personal@example.com')
})

test('a hand-picked firebase account never follows later gcloud picks', () => {
  const start = withDefaultAccounts({ selections: EMPTY_ACCOUNT_SELECTIONS, auth: AUTH })
  const handPicked = withAccountPick({ selections: start, key: 'firebase', value: 'personal@example.com', auth: AUTH })
  assert.equal(handPicked.firebaseHandPicked, true)
  const afterGcloud = withAccountPick({ selections: handPicked, key: 'gcloud', value: 'work@example.com', auth: AUTH })
  assert.equal(afterGcloud.firebase, 'personal@example.com')
})

test('firebaseAccountFor prefers the gcloud email, else active, else first', () => {
  assert.equal(firebaseAccountFor({ gcloudAccount: 'work@example.com', auth: AUTH }), 'work@example.com')
  assert.equal(firebaseAccountFor({ gcloudAccount: 'ops@example.com', auth: AUTH }), 'personal@example.com')
  const noActive: AuthStatus = { ...AUTH, firebase: { ...AUTH.firebase, account: undefined } }
  assert.equal(firebaseAccountFor({ gcloudAccount: undefined, auth: noActive }), 'work@example.com')
})

test('scope gating reads the SELECTED gh account, falling back to the active one', () => {
  assert.equal(selectedGhAccount({ auth: AUTH, login: 'personal-gh' })?.hasWorkflowScope, true)
  assert.equal(selectedGhAccount({ auth: AUTH, login: undefined })?.login, 'work-gh')
  assert.equal(selectedGhAccount({ auth: AUTH, login: 'work-gh' })?.hasWorkflowScope, false)
})

const BASE_PARAMS: BootstrapParams = {
  name: 'demo',
  directory: '/tmp/demo',
  gcpProject: 'demo',
  region: 'us-central1',
  apiServiceName: 'demo-api',
  firebaseProject: 'demo',
  hostingSite: 'demo',
  billingAccountId: '',
  githubRepo: 'demo',
  githubVisibility: 'private',
}

test('derive → setParams merges the picks into params as the T-097 identity fields', () => {
  const selections = {
    gcloud: 'personal@example.com',
    firebase: 'personal@example.com',
    github: 'personal-gh',
    atlasProfile: 'staging',
    firebaseHandPicked: false,
  }
  const merged = mergeAccountsIntoParams({ params: BASE_PARAMS, selections })
  assert.equal(merged.gcloudAccount, 'personal@example.com')
  assert.equal(merged.firebaseAccount, 'personal@example.com')
  assert.equal(merged.githubAccount, 'personal-gh')
  assert.equal(merged.atlasProfile, 'staging')
  assert.equal(merged.name, 'demo') // derived fields untouched
})

test('unset picks stay absent from the serialized params (pre-T-097 behavior)', () => {
  const merged = mergeAccountsIntoParams({ params: BASE_PARAMS, selections: EMPTY_ACCOUNT_SELECTIONS })
  const serialized = JSON.parse(JSON.stringify(merged))
  assert.ok(!('gcloudAccount' in serialized))
  assert.ok(!('firebaseAccount' in serialized))
  assert.ok(!('githubAccount' in serialized))
  assert.ok(!('atlasProfile' in serialized))
})
