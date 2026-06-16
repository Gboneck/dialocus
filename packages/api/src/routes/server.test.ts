import { test } from 'node:test'
import assert from 'node:assert/strict'
import { ticketIdFromFilename } from './server.js'

// The id must match scripts/run-tickets.sh ticket_id_from_filename(): `T-NNN`
// when present, else the basename without `.md`. The caller strips ✅/❌ first.
test('ticketIdFromFilename: T-NNN names keep their ticket id', () => {
  assert.equal(ticketIdFromFilename('T-002-foo.md'), 'T-002')
  assert.equal(ticketIdFromFilename('T-067-run-tickets-any-filename.md'), 'T-067')
})

test('ticketIdFromFilename: non-T names fall back to basename without .md', () => {
  assert.equal(ticketIdFromFilename('01-project-docs.md'), '01-project-docs')
  assert.equal(ticketIdFromFilename('05-launch.md'), '05-launch')
})
