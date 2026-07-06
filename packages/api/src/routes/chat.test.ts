import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveChatModel } from './chat.js'

// The per-thread override wins; a null override falls back to the global chat
// default (T-090). Pure resolver — no live spawn needed.
test('resolveChatModel: thread override wins over the global default', () => {
  const model = resolveChatModel({
    thread: { model: 'sonnet' },
    config: { chatModel: 'claude-opus-4-8' },
  })
  assert.equal(model, 'sonnet')
})

test('resolveChatModel: null override falls back to the global chat default', () => {
  const model = resolveChatModel({
    thread: { model: null },
    config: { chatModel: 'claude-haiku-4-5-20251001' },
  })
  assert.equal(model, 'claude-haiku-4-5-20251001')
})
