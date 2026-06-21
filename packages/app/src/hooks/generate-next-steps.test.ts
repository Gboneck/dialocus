import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { Proposal } from '@dialocus/shared'
import { buildProposalNotification, isBenignRefillError } from './generate-next-steps.js'

// The interesting behavior of `useGenerateNextSteps` lives in these two pure
// decisions — which refill outcomes announce themselves, and which errors are
// benign — so they're extracted from React/DOM and tested directly.

function proposal(id: string, title: string): Proposal {
  return {
    id,
    title,
    status: 'proposed',
    threadId: null,
    createdAt: '2026-06-20T00:00:00.000Z',
    body: '',
  }
}

const PROJECT = { projectId: 'proj-1', projectName: 'Acme' }

test('generated === 0 → no notification (pool already full)', () => {
  const result = buildProposalNotification({
    generated: 0,
    proposals: [proposal('a', 'Existing')],
    priorIds: new Set(['a']),
    ...PROJECT,
  })
  assert.equal(result, null)
})

test('generated === 1 with an unambiguous diff → names the new step', () => {
  const result = buildProposalNotification({
    generated: 1,
    proposals: [proposal('a', 'Old'), proposal('b', 'Wire up auth')],
    priorIds: new Set(['a']),
    ...PROJECT,
  })
  assert.deepEqual(result, {
    title: 'Dialocus',
    body: 'New next step for "Acme": Wire up auth',
    tag: 'proposals-proj-1',
  })
})

test('generated > 1 → count form, per-project tag', () => {
  const result = buildProposalNotification({
    generated: 2,
    proposals: [proposal('a', 'Old'), proposal('b', 'New one'), proposal('c', 'New two')],
    priorIds: new Set(['a']),
    ...PROJECT,
  })
  assert.deepEqual(result, {
    title: 'Dialocus',
    body: '2 new next steps for "Acme"',
    tag: 'proposals-proj-1',
  })
})

test('generated === 1 but ambiguous diff → falls back to count form', () => {
  // Server says it generated one, but the diff against the prior pool finds two new
  // ids (e.g. cache was stale). We can't name a single step, so use the count form.
  const result = buildProposalNotification({
    generated: 1,
    proposals: [proposal('b', 'New one'), proposal('c', 'New two')],
    priorIds: new Set(['a']),
    ...PROJECT,
  })
  assert.equal(result?.body, '1 new next steps for "Acme"')
})

test('409 already-in-flight is benign', () => {
  assert.equal(isBenignRefillError(Object.assign(new Error('busy'), { status: 409 })), true)
})

test('400 feature-disabled is benign', () => {
  assert.equal(isBenignRefillError(Object.assign(new Error('Next Steps not enabled'), { status: 400 })), true)
})

test('500 is a real failure', () => {
  assert.equal(isBenignRefillError(Object.assign(new Error('boom'), { status: 500 })), false)
})

test('null / status-less errors are real failures', () => {
  assert.equal(isBenignRefillError(null), false)
  assert.equal(isBenignRefillError(new Error('network')), false)
})
