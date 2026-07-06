import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildClaudeArgs } from './claude-runner.js'

// The cheapest guard that the model is actually threaded through to the spawn
// (T-090): the caller-supplied model appears as an adjacent `--model <model>` pair.
test('buildClaudeArgs emits --model with the supplied model', () => {
  const args = buildClaudeArgs({
    message: 'hi',
    mode: 'tech-lead',
    model: 'claude-haiku-4-5-20251001',
    sessionId: null,
  })
  const i = args.indexOf('--model')
  assert.notEqual(i, -1, 'expected a --model flag')
  assert.equal(args[i + 1], 'claude-haiku-4-5-20251001')
})
