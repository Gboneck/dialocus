import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendTicket, isPlainTicketLine, removeMovableTicket, removeTicket, renameTicket, ticketFilenameOnLine } from './ticket-lists.js'

const QUEUE = [
  '# Ticket queue',
  '✅ T-001-done.md',
  '❌ T-002-failed.md',
  'T-003-pending.md',
  '',
].join('\n')

test('ticketFilenameOnLine: strips ✅/❌ run markers, leaves plain lines alone', () => {
  assert.equal(ticketFilenameOnLine('✅ T-001-done.md'), 'T-001-done.md')
  assert.equal(ticketFilenameOnLine('❌ T-002-failed.md'), 'T-002-failed.md')
  assert.equal(ticketFilenameOnLine('  T-003-pending.md  '), 'T-003-pending.md')
})

test('ticketFilenameOnLine: a comment can never look like a filename', () => {
  assert.equal(ticketFilenameOnLine('# T-003-pending.md'), '# T-003-pending.md')
})

// isPlainTicketLine must agree with next_ticket() in scripts/run-tickets.sh,
// which skips blanks, comments, ✅ and ❌ — everything else is the next run.
test('isPlainTicketLine: only unmarked ticket lines are pending/movable', () => {
  assert.equal(isPlainTicketLine('T-003-pending.md'), true)
  assert.equal(isPlainTicketLine('  T-003-pending.md  '), true)
  assert.equal(isPlainTicketLine('✅ T-001-done.md'), false)
  assert.equal(isPlainTicketLine('❌ T-002-failed.md'), false)
  assert.equal(isPlainTicketLine('# Ticket queue'), false)
  assert.equal(isPlainTicketLine(''), false)
})

// The trap this guards: a ❌ line is not completed, so `!completed` would call it
// pending — offering a Backlog button the server 404s, and lighting up Run Next
// on a queue the runner considers exhausted.
test('isPlainTicketLine: a failed line is neither completed nor pending', () => {
  assert.equal(isPlainTicketLine('❌ T-002-failed.md'), false)
})

// --- removeMovableTicket: the source half of a move ---

test('removeMovableTicket: drops a plain line and reports it', () => {
  const { content, removed } = removeMovableTicket({ content: QUEUE, filename: 'T-003-pending.md' })
  assert.equal(removed, true)
  assert.equal(content.includes('T-003-pending.md'), false)
  assert.equal(content.includes('✅ T-001-done.md'), true)
})

// The safety property: run history is immutable, so a completed or failed
// ticket can never be moved out of queue.txt. The route turns this into a 404.
test('removeMovableTicket: refuses ✅ and ❌ lines', () => {
  for (const filename of ['T-001-done.md', 'T-002-failed.md']) {
    const { content, removed } = removeMovableTicket({ content: QUEUE, filename })
    assert.equal(removed, false, `${filename} must not be movable`)
    assert.equal(content, QUEUE)
  }
})

test('removeMovableTicket: an absent filename is not removed', () => {
  const { removed } = removeMovableTicket({ content: QUEUE, filename: 'T-099-nope.md' })
  assert.equal(removed, false)
})

// --- appendTicket: the destination half of a move ---

test('appendTicket: appends at the end, so a promoted ticket runs after pending ones', () => {
  const content = appendTicket({ content: QUEUE, filename: 'T-050-promoted.md' })
  const lastLine = content.trimEnd().split('\n').at(-1)
  assert.equal(lastLine, 'T-050-promoted.md')
})

test('appendTicket: creates the first line of an empty (missing) list', () => {
  assert.equal(appendTicket({ content: '', filename: 'T-050-promoted.md' }), 'T-050-promoted.md\n')
})

test('appendTicket: adds a separating newline when the list lacks a trailing one', () => {
  assert.equal(appendTicket({ content: '# Backlog', filename: 'T-050.md' }), '# Backlog\nT-050.md\n')
})

test('appendTicket: never duplicates a filename already in the destination', () => {
  assert.equal(appendTicket({ content: QUEUE, filename: 'T-003-pending.md' }), QUEUE)
  // Including under a run marker — re-adding T-001 would re-run a done ticket.
  assert.equal(appendTicket({ content: QUEUE, filename: 'T-001-done.md' }), QUEUE)
})

// --- renameTicket / removeTicket: the rename + delete handlers ---

test('renameTicket: re-points a plain line', () => {
  const content = renameTicket({ content: QUEUE, filename: 'T-003-pending.md', newFilename: 'T-003-renamed.md' })
  assert.equal(content.includes('T-003-renamed.md'), true)
  assert.equal(content.includes('T-003-pending.md'), false)
})

test('renameTicket: re-points a marked line and preserves its marker', () => {
  const content = renameTicket({ content: QUEUE, filename: 'T-001-done.md', newFilename: 'T-001-renamed.md' })
  assert.equal(content.includes('✅ T-001-renamed.md'), true)
})

test('renameTicket: leaves a list that does not hold the ticket untouched', () => {
  assert.equal(renameTicket({ content: QUEUE, filename: 'T-099-nope.md', newFilename: 'T-099-new.md' }), QUEUE)
})

test('removeTicket: drops the line whatever its marker — the ticket file is gone', () => {
  for (const filename of ['T-001-done.md', 'T-002-failed.md', 'T-003-pending.md']) {
    const content = removeTicket({ content: QUEUE, filename })
    assert.equal(content.includes(filename), false)
  }
})

test('removeTicket: keeps comments and other tickets', () => {
  const content = removeTicket({ content: QUEUE, filename: 'T-003-pending.md' })
  assert.equal(content.includes('# Ticket queue'), true)
  assert.equal(content.includes('✅ T-001-done.md'), true)
})
