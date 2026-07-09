// Pure line rewriting for the two ticket list files, `docs/tickets/queue.txt`
// and `docs/tickets/backlog.txt`. Both hold one ticket filename per line, with
// `#` comments and blank lines allowed. The queue additionally carries run
// history: a line prefixed `✅` (done) or `❌` (failed) is written by
// scripts/run-tickets.sh and is immutable — only *plain* (unmarked) lines can
// be moved between the lists.
//
// The runner reads queue.txt and nothing else. That is the whole safety
// property of the backlog: a ticket parked there is structurally unreachable by
// Run Next / Run All, and becomes runnable only by being promoted — moved onto
// a plain line in queue.txt. Nothing here should ever teach the runner about
// backlog.txt.

const RUN_MARKER = /^[✅❌]\s*/

// The ticket filename a list line refers to, with any ✅/❌ run marker stripped.
// Comment lines yield their `#...` text, which can never equal a filename, so
// callers don't have to filter them out separately.
export function ticketFilenameOnLine(line: string): string {
  return line.trim().replace(RUN_MARKER, '').trim()
}

// A plain line carries no ✅/❌ run marker. This is exactly the predicate
// next_ticket() in scripts/run-tickets.sh uses to pick the next ticket to run,
// so a plain queue line is simultaneously "pending" and "movable" — and a
// marked one is neither runnable nor movable. Callers must not substitute
// `!completed` for it: a ❌ line is not completed, but it is still history.
export function isPlainTicketLine(line: string): boolean {
  return line.trim() !== '' && !line.trim().startsWith('#') && !RUN_MARKER.test(line.trim())
}

// Whether this line is a movable ticket entry for `filename`: the bare filename
// with no run marker. `✅ foo.md` is history and stays where it is.
function isMovableLineFor({ line, filename }: { line: string; filename: string }): boolean {
  return line.trim() === filename
}

// Drop the plain line for `filename`, refusing ✅/❌ lines. `removed` is false
// when the filename isn't present as a movable line — the caller's 404.
export function removeMovableTicket({
  content,
  filename,
}: {
  content: string
  filename: string
}): { content: string; removed: boolean } {
  const lines = content.split('\n')
  const kept = lines.filter((line) => !isMovableLineFor({ line, filename }))
  return { content: kept.join('\n'), removed: kept.length !== lines.length }
}

// Append `filename` as a plain line at the end of the list, so a promoted
// ticket runs after everything already pending. A no-op when the filename is
// already listed under any marker, so a move can't duplicate it.
export function appendTicket({ content, filename }: { content: string; filename: string }): string {
  const alreadyListed = content.split('\n').some((line) => ticketFilenameOnLine(line) === filename)
  if (alreadyListed) return content

  const needsNewline = content !== '' && !content.endsWith('\n')
  return `${content}${needsNewline ? '\n' : ''}${filename}\n`
}

// Point every line for `filename` at `newFilename`, preserving each line's run
// marker. Used by the ticket rename handler against both lists.
export function renameTicket({
  content,
  filename,
  newFilename,
}: {
  content: string
  filename: string
  newFilename: string
}): string {
  return content
    .split('\n')
    .map((line) => (ticketFilenameOnLine(line) === filename ? line.replace(filename, newFilename) : line))
    .join('\n')
}

// Drop every line for `filename` regardless of run marker. Used by the ticket
// delete handler: the ticket file is gone, so its history is meaningless.
export function removeTicket({ content, filename }: { content: string; filename: string }): string {
  return content
    .split('\n')
    .filter((line) => ticketFilenameOnLine(line) !== filename)
    .join('\n')
}

// A ticket's number is not stored anywhere: it lives in the `T-NNN-` filename
// prefix, and its presence is exactly what marks the ticket as scheduled to run.
// So demoting to the backlog strips the prefix and promoting adds a fresh one
// (T-110) — the four helpers below are that rename, plus the H1 rewrite that
// keeps the file from contradicting its own name.

const NUMBER_PREFIX = /^T-\d+-/
// Anchored, like ticketIdFromFilename()'s /^T-\d+/: only a leading `T-NNN` is a
// ticket number. A slug that happens to contain `T-12` mid-name is not one.
const LEADING_NUMBER = /^T-(\d+)/
const HEADING_LINE = /^# (.*)$/m

// Zero-padded to 3 digits, and wider once the count outgrows `T-999`.
function padTicketNumber(number: number): string {
  return String(number).padStart(3, '0')
}

// `T-104-foo.md` → `foo.md`. Idempotent: a name with no number is returned as-is.
export function stripTicketNumber(filename: string): string {
  return filename.replace(NUMBER_PREFIX, '')
}

// Prefix `filename` with `number`, replacing any number it already carries — the
// promote-an-already-numbered-backlog-ticket case is just strip-then-add.
export function numberTicketFilename({ filename, number }: { filename: string; number: number }): string {
  return `T-${padTicketNumber(number)}-${stripTicketNumber(filename)}`
}

// The next number to hand out: one past the highest ever seen. Numbers are never
// reused, because `logs/<ticketId>.log` and `logs/<ticketId>-status.json` are
// keyed by ticket id — recycling `T-104` would collide with the previous T-104's
// run history. Callers pass every line of both lists (✅/❌ history included, so
// a completed ticket's number stays spent) and every `docs/tickets/*.md`
// filename (so a number survives its ticket being unlisted).
export function nextTicketNumber({ lines, filenames }: { lines: string[]; filenames: string[] }): number {
  const names = [...lines.map(ticketFilenameOnLine), ...filenames]
  const numbers = names.map((name) => Number(name.match(LEADING_NUMBER)?.[1] ?? 0))
  return Math.max(0, ...numbers) + 1
}

// The ticket's human title: its H1 text with any `T-NNN: ` prefix stripped. Null
// when the file has no H1 — the caller then falls back to the filename slug.
// Reading the H1 rather than the slug preserves capitalization and punctuation.
export function ticketTitleFromContent(content: string): string | null {
  const heading = content.match(HEADING_LINE)
  return heading ? heading[1].replace(/^T-\d+:\s*/, '').trim() : null
}

// Rewrite the first `# ` line to `# T-NNN: <title>`, or `# <title>` when
// `number` is null (a demote). Content with no `# ` line is returned untouched:
// a ticket that never had a heading doesn't grow one here.
export function setTicketHeading({
  content,
  number,
  title,
}: {
  content: string
  number: number | null
  title: string
}): string {
  const prefix = number === null ? '' : `T-${padTicketNumber(number)}: `
  // Function replacer, so a `$&` or `$1` in a human-written title is a literal.
  return content.replace(HEADING_LINE, () => `# ${prefix}${title}`)
}
