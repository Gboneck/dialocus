import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  appendTicket,
  isPlainTicketLine,
  nextTicketNumber,
  numberTicketFilename,
  removeMovableTicket,
  removeTicket,
  renameTicket,
  setTicketHeading,
  stripTicketNumber,
  ticketFilenameOnLine,
  ticketTitleFromContent,
} from './ticket-lists.js'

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

// --- Ticket numbering (T-110) ---
//
// A number means "scheduled to run": demote strips it, promote assigns a fresh one.

test('stripTicketNumber: drops a T-NNN- prefix, and is idempotent', () => {
  assert.equal(stripTicketNumber('T-104-backlog-ticket-queue.md'), 'backlog-ticket-queue.md')
  assert.equal(stripTicketNumber('backlog-ticket-queue.md'), 'backlog-ticket-queue.md')
  assert.equal(stripTicketNumber(stripTicketNumber('T-104-foo.md')), 'foo.md')
})

test('stripTicketNumber: only a leading number is a ticket number', () => {
  assert.equal(stripTicketNumber('fix-T-104-regression.md'), 'fix-T-104-regression.md')
})

test('numberTicketFilename: numbers an unnumbered name, padding to 3 digits', () => {
  assert.equal(numberTicketFilename({ filename: 'foo.md', number: 7 }), 'T-007-foo.md')
  assert.equal(numberTicketFilename({ filename: 'foo.md', number: 110 }), 'T-110-foo.md')
})

// Promoting a backlog ticket that still carries a number from before T-110: the
// rename is strip-then-add, so the stale number is replaced, never doubled.
test('numberTicketFilename: replaces an existing number rather than prefixing it', () => {
  assert.equal(numberTicketFilename({ filename: 'T-012-old.md', number: 111 }), 'T-111-old.md')
})

test('numberTicketFilename: a number past 999 is widened, not truncated', () => {
  assert.equal(numberTicketFilename({ filename: 'foo.md', number: 1000 }), 'T-1000-foo.md')
})

test('nextTicketNumber: one past the highest number in the lists', () => {
  const lines = ['# comment', 'T-003-pending.md', 'T-005-parked.md']
  assert.equal(nextTicketNumber({ lines, filenames: [] }), 6)
})

// A completed ticket's number stays spent forever: logs/T-001.log is keyed by it.
test('nextTicketNumber: reads numbers off ✅/❌ history lines', () => {
  const lines = ['✅ T-009-done.md', '❌ T-012-failed.md', 'T-002-pending.md']
  assert.equal(nextTicketNumber({ lines, filenames: [] }), 13)
})

// A ticket deleted from both lists still owns its number while its file survives.
test('nextTicketNumber: considers filenames absent from every list', () => {
  assert.equal(nextTicketNumber({ lines: ['T-002-pending.md'], filenames: ['T-050-orphan.md'] }), 51)
})

test('nextTicketNumber: 1 when nothing is numbered', () => {
  assert.equal(nextTicketNumber({ lines: [], filenames: [] }), 1)
  assert.equal(nextTicketNumber({ lines: ['# comment', '', 'unnumbered.md'], filenames: [] }), 1)
})

// max+1, never lowest-free: reuse would collide with the old T-002's run logs.
test('nextTicketNumber: a gap in the sequence is never filled', () => {
  assert.equal(nextTicketNumber({ lines: ['T-001-a.md', 'T-004-d.md'], filenames: [] }), 5)
})

test('setTicketHeading: adds a number to a plain heading', () => {
  assert.equal(
    setTicketHeading({ content: '# Backlog ticket queue\n\nBody.\n', number: 104, title: 'Backlog ticket queue' }),
    '# T-104: Backlog ticket queue\n\nBody.\n',
  )
})

test('setTicketHeading: strips the number when demoting', () => {
  assert.equal(
    setTicketHeading({ content: '# T-104: Backlog ticket queue\n\nBody.\n', number: null, title: 'Backlog ticket queue' }),
    '# Backlog ticket queue\n\nBody.\n',
  )
})

test('setTicketHeading: replaces an existing number', () => {
  assert.equal(
    setTicketHeading({ content: '# T-012: Old\n', number: 111, title: 'Old' }),
    '# T-111: Old\n',
  )
})

// The title comes from the H1, not the filename slug, so the human's
// capitalization and punctuation survive a round trip through the backlog.
test('setTicketHeading: preserves the title exactly as written', () => {
  const content = "# T-104: Neal's tickets: don't re-slug them!\n"
  const title = ticketTitleFromContent(content)
  assert.equal(title, "Neal's tickets: don't re-slug them!")
  assert.equal(setTicketHeading({ content, number: null, title: title! }), "# Neal's tickets: don't re-slug them!\n")
})

test('setTicketHeading: rewrites only the first heading, leaving body ## sections alone', () => {
  const content = '# T-104: Title\n\n## Goal\n\n# not-a-heading-in-prose\n'
  assert.equal(setTicketHeading({ content, number: null, title: 'Title' }), '# Title\n\n## Goal\n\n# not-a-heading-in-prose\n')
})

// Don't invent a heading for a file that never had one.
test('setTicketHeading: content with no `# ` line is returned untouched', () => {
  const content = '## Goal\n\nNo H1 here.\n'
  assert.equal(setTicketHeading({ content, number: 5, title: 'Whatever' }), content)
})

test('setTicketHeading: number → strip → number round-trips to the original heading', () => {
  const original = '# T-104: Backlog ticket queue\n\nBody.\n'
  const title = ticketTitleFromContent(original)!
  const stripped = setTicketHeading({ content: original, number: null, title })
  assert.equal(setTicketHeading({ content: stripped, number: 104, title }), original)
})

test('ticketTitleFromContent: null when the file has no H1', () => {
  assert.equal(ticketTitleFromContent('## Goal\n\nNo H1.\n'), null)
  assert.equal(ticketTitleFromContent('# Plain title\n'), 'Plain title')
})
