import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  EMPTY_LINKED_ACCOUNT_SELECTIONS,
  HOST_DEFAULT,
  linkedAccountOptions,
  linkedAccountsSavePayload,
  selectionsFromProject,
} from './linked-accounts.js'

test('options: host default first, then every host login', () => {
  const options = linkedAccountOptions({
    hostAccounts: ['work@example.com', 'personal@example.com'],
    storedValue: undefined,
  })
  assert.deepEqual(
    options.map((o) => o.value),
    [HOST_DEFAULT, 'work@example.com', 'personal@example.com'],
  )
  assert.equal(options[0].label, 'Host default (active login)')
  assert.ok(options.every((o) => !o.missingOnHost))
})

test('options: a stored value that is a host login is not duplicated or flagged', () => {
  const options = linkedAccountOptions({
    hostAccounts: ['work@example.com', 'personal@example.com'],
    storedValue: 'personal@example.com',
  })
  assert.deepEqual(
    options.map((o) => o.value),
    [HOST_DEFAULT, 'work@example.com', 'personal@example.com'],
  )
  assert.ok(options.every((o) => !o.missingOnHost))
})

test('options: a stored value missing from the host is appended, flagged, and labeled', () => {
  const options = linkedAccountOptions({
    hostAccounts: ['work@example.com'],
    storedValue: 'gone@other-machine.com',
  })
  const stored = options[options.length - 1]
  assert.equal(stored.value, 'gone@other-machine.com')
  assert.equal(stored.label, 'gone@other-machine.com (not logged in on this host)')
  assert.equal(stored.missingOnHost, true)
})

test('options: no host logins (CLI absent) still offers default + stored, flagged', () => {
  const options = linkedAccountOptions({ hostAccounts: [], storedValue: 'stored@example.com' })
  assert.deepEqual(
    options.map((o) => o.value),
    [HOST_DEFAULT, 'stored@example.com'],
  )
  assert.equal(options[1].missingOnHost, true)
})

test('options: auth probe still loading (undefined) lists the stored value without the flag', () => {
  const options = linkedAccountOptions({ hostAccounts: undefined, storedValue: 'stored@example.com' })
  assert.deepEqual(
    options.map((o) => o.value),
    [HOST_DEFAULT, 'stored@example.com'],
  )
  assert.equal(options[1].label, 'stored@example.com')
  assert.equal(options[1].missingOnHost, false)
})

test('seeding: absent project identities become host default, stored ones carry over', () => {
  const selections = selectionsFromProject({
    gcloudAccount: 'work@example.com',
    firebaseAccount: undefined,
    githubAccount: 'work-gh',
    atlasProfile: undefined,
  })
  assert.deepEqual(selections, {
    gcloudAccount: 'work@example.com',
    firebaseAccount: HOST_DEFAULT,
    githubAccount: 'work-gh',
    atlasProfile: HOST_DEFAULT,
  })
})

test('save payload: host default clears with null, picks store the identity', () => {
  const payload = linkedAccountsSavePayload({
    ...EMPTY_LINKED_ACCOUNT_SELECTIONS,
    githubAccount: 'personal-gh',
  })
  assert.deepEqual(payload, {
    gcloudAccount: null,
    firebaseAccount: null,
    githubAccount: 'personal-gh',
    atlasProfile: null,
  })
})
