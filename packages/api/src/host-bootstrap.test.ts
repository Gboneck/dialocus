import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mergeEnvContent, selectPulledDownEnv, HOST_SPECIFIC_ENV_KEYS } from './host-bootstrap.js'

// --- mergeEnvContent (the only .env file-format logic) ---

test('mergeEnvContent preserves unrelated keys, comments, and blank lines', () => {
  const existing = ['# header', 'OPENAI_API_KEY=sk-keep', '', 'OTHER=stays'].join('\n')
  const result = mergeEnvContent({ existing, updates: { MONGODB_URI: 'mongodb://new' } })
  assert.match(result, /# header/)
  assert.match(result, /OPENAI_API_KEY=sk-keep/)
  assert.match(result, /OTHER=stays/)
  assert.match(result, /MONGODB_URI=mongodb:\/\/new/)
})

test('mergeEnvContent updates an existing key in place, not appending a duplicate', () => {
  const existing = 'MONGODB_DB=old\nKEEP=1'
  const result = mergeEnvContent({ existing, updates: { MONGODB_DB: 'dialocus' } })
  assert.match(result, /MONGODB_DB=dialocus/)
  assert.doesNotMatch(result, /MONGODB_DB=old/)
  // exactly one MONGODB_DB line
  assert.equal(result.split('\n').filter((l) => l.startsWith('MONGODB_DB=')).length, 1)
})

test('mergeEnvContent appends a brand-new key', () => {
  const result = mergeEnvContent({ existing: 'A=1', updates: { B: '2' } })
  assert.equal(result, 'A=1\nB=2\n')
})

test('mergeEnvContent quotes a value with whitespace / special characters', () => {
  const result = mergeEnvContent({ existing: '', updates: { NOTE: 'has space # and hash' } })
  assert.equal(result, "NOTE='has space # and hash'\n")
})

test('mergeEnvContent leaves a no-quote-needed value bare', () => {
  const result = mergeEnvContent({ existing: '', updates: { URI: 'mongodb+srv://u:p@h/db?w=majority' } })
  assert.equal(result, 'URI=mongodb+srv://u:p@h/db?w=majority\n')
})

test('mergeEnvContent on empty existing is just the updates', () => {
  const result = mergeEnvContent({ existing: '', updates: { A: '1', B: '2' } })
  assert.equal(result, 'A=1\nB=2\n')
})

// --- selectPulledDownEnv (pull-down key selection) ---

test('selectPulledDownEnv excludes the host-specific keys and includes all others', () => {
  const resolved = {
    MONGODB_URI: 'mongodb://source-host',
    MONGODB_DB: 'dialocus',
    DIALOCUS_PROJECTS_ROOT: '/Users/neal/workspace',
    OPENAI_API_KEY: 'sk-1',
    ANTHROPIC_API_KEY: 'sk-2',
  }
  assert.deepEqual(selectPulledDownEnv({ resolved }), {
    OPENAI_API_KEY: 'sk-1',
    ANTHROPIC_API_KEY: 'sk-2',
  })
})

test('HOST_SPECIFIC_ENV_KEYS is the documented host-owned set', () => {
  assert.deepEqual([...HOST_SPECIFIC_ENV_KEYS], ['MONGODB_URI', 'MONGODB_DB', 'DIALOCUS_PROJECTS_ROOT'])
})
