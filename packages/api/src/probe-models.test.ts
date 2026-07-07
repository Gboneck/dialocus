import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseProbedModels } from './claude-runner.js'

// The probe asks Claude for a JSON string array but the model may wrap prose
// around it, so parseProbedModels extracts first `[` … last `]` before parsing —
// the same tolerance generateProposals uses. No subprocess is spawned here.
test('parseProbedModels pulls the array out of surrounding prose', () => {
  const text = 'Here are the models I can use: [ "claude-opus-4-8", "claude-sonnet-5" ] — hope that helps'
  assert.deepEqual(parseProbedModels(text), ['claude-opus-4-8', 'claude-sonnet-5'])
})

test('parseProbedModels parses a bare JSON array', () => {
  assert.deepEqual(
    parseProbedModels('["claude-opus-4-8","claude-haiku-4-5-20251001"]'),
    ['claude-opus-4-8', 'claude-haiku-4-5-20251001'],
  )
})

test('parseProbedModels dedupes while preserving order', () => {
  assert.deepEqual(
    parseProbedModels('["opus","sonnet","opus","haiku"]'),
    ['opus', 'sonnet', 'haiku'],
  )
})

test('parseProbedModels throws when no array is present', () => {
  assert.throws(() => parseProbedModels('I am not sure which models are available.'))
})

test('parseProbedModels throws on an empty array', () => {
  assert.throws(() => parseProbedModels('[]'))
})

test('parseProbedModels throws on a non-string array', () => {
  assert.throws(() => parseProbedModels('[1, 2, 3]'))
})

test('parseProbedModels throws on malformed JSON', () => {
  assert.throws(() => parseProbedModels('["opus", "sonnet"'))
})
