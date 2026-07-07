import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolveChatModel, resolveChatEffort } from './chat.js'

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

// Same override-wins rule for the effort (T-101).
test('resolveChatEffort: thread override wins over the global default', () => {
  const effort = resolveChatEffort({
    thread: { effort: 'low' },
    config: { chatEffort: 'xhigh' },
  })
  assert.equal(effort, 'low')
})

test('resolveChatEffort: null override falls back to the global chat effort', () => {
  const effort = resolveChatEffort({
    thread: { effort: null },
    config: { chatEffort: 'max' },
  })
  assert.equal(effort, 'max')
})
