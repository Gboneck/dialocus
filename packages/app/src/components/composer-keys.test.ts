import { test } from 'node:test'
import assert from 'node:assert/strict'
import { shouldSubmitOnEnter } from './composer-keys.js'

// The composer's Enter key means two different things depending on viewport width:
// send on desktop, newline on mobile (where a Send button is the submit affordance).
// The decision is extracted from the component so it's testable without a DOM.

const DESKTOP = { key: 'Enter', shiftKey: false, isComposing: false, isDesktopWidth: true }

test('desktop: plain Enter sends', () => {
  assert.equal(shouldSubmitOnEnter(DESKTOP), true)
})

test('desktop: Shift+Enter inserts a newline', () => {
  assert.equal(shouldSubmitOnEnter({ ...DESKTOP, shiftKey: true }), false)
})

test('desktop: Enter mid-IME-composition confirms the candidate, never sends', () => {
  assert.equal(shouldSubmitOnEnter({ ...DESKTOP, isComposing: true }), false)
})

test('mobile: plain Enter inserts a newline — the Send button is the only way to send', () => {
  assert.equal(shouldSubmitOnEnter({ ...DESKTOP, isDesktopWidth: false }), false)
})

test('mobile: Shift+Enter still inserts a newline', () => {
  assert.equal(shouldSubmitOnEnter({ ...DESKTOP, shiftKey: true, isDesktopWidth: false }), false)
})

test('any other key never submits, at either width', () => {
  for (const isDesktopWidth of [true, false]) {
    for (const key of ['a', 'Tab', 'Escape', 'NumpadEnter']) {
      assert.equal(shouldSubmitOnEnter({ ...DESKTOP, key, isDesktopWidth }), false, `${key} @ desktop=${isDesktopWidth}`)
    }
  }
})
