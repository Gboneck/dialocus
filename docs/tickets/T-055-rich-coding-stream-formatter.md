# T-055: Rich live feed for coding-step logs

## Goal

The ticket run progress panel shows almost nothing while a coding agent works. A run that
involves dozens of assistant turns and tool calls collapses to three lines:

```
[13:09:16] Starting T-054 (Coding 1)
[13:10:48] Tool: TaskCreate
[13:21:43] Completed
```

An 11-minute stretch reads as a frozen UI. The transport is fine — the panel already polls
the selected step's log every 2s while it's running (`project-settings.tsx:125-130`). The
problem is purely the **data**: the per-step coding log is populated by a brittle, near-blind
shell parser.

In `run-tickets.sh`, the `claude` stream-json output is piped through a `while read` loop that
does `grep -o '"tool_name":"[^"]*"'`. But `tool_name` is **not a field in the stream-json
format** — tool calls are `tool_use` content blocks with a `name` field. So the parser misses
essentially every event by accident. It also never logs tool *results*, assistant *text*, or
any heartbeat, and its `'"input":{[^}]*}'` arg-grep breaks on any nested braces (i.e. almost
every tool input).

Meanwhile the full, rich stream is already `tee`'d to `logs/<ticketId>.log` (often 1+ MB of
`assistant`/`user`/`tool_use`/`tool_use_result` events) — and thrown away by the UI.

This ticket replaces the broken parser with a small, correct Node stream formatter so the
existing panel shows a live, flowing feed of what the coding agent is actually doing.

## Work

### 1. Add a stream formatter, written to disk by the script at runtime

`scripts/run-tickets.sh` is the **only** file distributed to managed projects (the API copies
just this one file before each run — `server.ts` `POST /tickets/run`). A sibling `.mjs` file
would not propagate. So the script must materialize the formatter itself.

At the top of `run-tickets.sh` (after `LOG_DIR` is set and `mkdir -p "$LOG_DIR"`), write the
formatter to `"$LOG_DIR/format-stream.mjs"` from a **single-quoted heredoc** (`<<'EOF'`) so
bash performs no interpolation on the JS body. Store the path in a variable, e.g.
`FORMATTER="$LOG_DIR/format-stream.mjs"`.

The formatter is a Node script (Node is the project runtime — no new dependency). Interface:

```
node format-stream.mjs <stepLogPath>
```

- Reads newline-delimited stream-json on **stdin**, one JSON object per line.
- **Appends** a formatted, human-readable line (or lines) per meaningful event to
  `stepLogPath`. Each line is prefixed with a `[HH:MM:SS]` local timestamp.
- Wrap each line's parse/handle in try/catch — a malformed or partial line is skipped
  silently, never crashes the process (the feed must keep flowing).

Event handling:

- `assistant` event → iterate `message.content` blocks:
  - `tool_use` → `🔧 <name> <keyArg>`. Derive `keyArg` from the **parsed input object**
    (not regex), per tool: `file_path` for Read/Write/Edit, a truncated `command` for Bash,
    `pattern` (+ `path`) for Grep/Glob, `description` for Task/Agent, etc. Fall back to the
    first short string field, or nothing. Record `tool_use_id → name` in a map so results
    can be labeled in the next step.
  - `text` → `💬 <text>` truncated to ~140 chars, collapsed to a single line.
  - `thinking` → a single `💭 thinking…` marker. Do **not** dump thinking content (it is
    large and carries a signature).
- `user` event with a `tool_use_result` → look up the tool name via the id map and emit
  `✓ <name> — <short summary>` on success or `✗ <name> — <short error>` when the result is
  an error. Keep the summary to ~140 chars (e.g. result length, first line, or error text).
- `result` (final) event → `✓ Completed (<duration if available>, <num_turns> turns)`.
- `system` init event → optional single line (e.g. `▶ session started · <model>`); fine to
  skip. `rate_limit_event` → skip.

### 2. Heartbeat so long single operations don't look frozen

The formatter maintains an idle timer. If no line has been written for ~30s, append:

```
[HH:MM:SS] ⏱ still working… (<N>m elapsed, last: <lastTool or "thinking">)
```

Reset the timer on every real event. Clear it when stdin closes. This is why the formatter is
Node and not bash — a timer that fires during a long gap is trivial in Node and awkward in a
shell read loop.

### 3. Wire both pipe sites to the formatter

There are **two** identical broken blocks — the first-run coding agent (~`run-tickets.sh:375-387`)
and the retry coding agent (~`run-tickets.sh:485-498`). Replace **both** `| tee … | while IFS= read … done`
blocks with a pipe into the formatter, preserving the existing behavior around them:

- Keep `2>>"$coding_log"` (agent stderr still goes to the step log).
- Keep `tee "$log_file"` (first run) / `tee -a "$log_file"` (retry) — the full raw stream
  archive at `logs/<ticketId>.log` is unchanged.
- Pipe the tee output into `node "$FORMATTER" "$coding_log"` instead of the `while` loop.
- The `[time] Starting …` line is still echoed to the step log before the pipe; the formatter
  appends after it. The `set +o pipefail` / `PIPESTATUS[0]` exit-code capture must still read
  **claude's** exit code (claude remains first in the pipeline), so the failure handling at
  `run-tickets.sh:388-396` keeps working.

Remove the now-dead `tool_name`/`tool_input` grep logic entirely (both copies). No other
references to it exist.

### Out of scope

- **No UI changes.** The panel already tails `<ticketId>-<stepId>.log` every 2s; it will
  render the richer lines as-is.
- **Testing-step logs** are already readable (the QA agent runs with `--print` and writes its
  full text output to `<ticketId>-testing-N.log`). Don't touch the QA path.
- No transport change (SSE/WebSocket). 2s polling is sufficient for this; the fix is the data.

### Verification (do this before closing)

You cannot rely on the dashboard for this. Verify the formatter directly against a real
archived stream, which is the same format it will receive live:

```bash
node logs/format-stream.mjs /tmp/feed-test.log < logs/T-054.log
cat /tmp/feed-test.log
```

(If `logs/format-stream.mjs` doesn't exist yet, run the script once or copy the heredoc body
out to test.) Confirm the output is a readable narrative: tool calls with sensible args, tool
results, occasional text/thinking markers — dozens of lines, not three. Then trigger a real
run from the dashboard and confirm the coding step's panel fills in live as the agent works.

---

## Doc Changes

When done, make an intentional decision about each and fill in `## Changes`.

**PRODUCT.md** — likely no change (internal tooling detail, not a product workflow). Confirm.

**PRODUCT_ZOOMED.md** — likely no change. Confirm.

**ENGINEERING.md** — if it describes the ticket runner / progress streaming, update the
description of how coding-step logs are produced (Node stream formatter, not inline grep).

**ENGINEERING_ZOOMED.md** — document the formatter: that `run-tickets.sh` writes
`format-stream.mjs` to `logs/` at runtime from a quoted heredoc (so single-file distribution
still works), its `node format-stream.mjs <stepLogPath>` interface, the stream-json event
shapes it consumes (`assistant`/`user`/`result`, `tool_use`/`tool_use_result`), the
`tool_use_id → name` correlation, and the 30s heartbeat. Note that the full raw stream archive
at `logs/<ticketId>.log` is still produced by `tee` and is separate from the formatted
per-step log the UI reads.

If a doc didn't need updating, say why.

## QA Flows

<!-- For the QA runner agent, not for you to implement. Do not write test files. -->

- Triggering a ticket run from a project's Tickets tab and opening the run progress panel
  shows the coding step's log filling in with a live feed — tool calls, tool results, and
  occasional text — that updates roughly every couple of seconds while the agent works, rather
  than sitting on a single "Starting…" line.
- During a long-running step with no new events for a while, a "still working…" heartbeat line
  appears so the panel never looks frozen.
- The step is still marked Done/Failed correctly when the run finishes (status transitions
  unaffected).

## Changes

**PRODUCT.md** — no change. This is an internal tooling/observability detail (how a coding
step's log is rendered), not a product workflow or business rule.

**PRODUCT_ZOOMED.md** — no change, same reason.

**ENGINEERING.md** — updated the **QA Loop** bullet: coding-step logs are now a live feed
produced by the `format-stream.mjs` Node formatter (tool calls/results/text/thinking + 30s
heartbeat), with the full raw stream still archived to `logs/<ticketId>.log` by `tee`.

**ENGINEERING_ZOOMED.md** — added a **Coding-step live feed (`format-stream.mjs`)** subsection
under the QA Loop: that `run-tickets.sh` materializes the formatter to `logs/` at runtime from
a quoted heredoc (single-file distribution), the `node format-stream.mjs <stepLogPath>`
interface, the stream-json event shapes consumed, the `tool_use_id → name` correlation, the
30s heartbeat, that the formatted per-step log is separate from the raw `tee` archive, and that
`claude` stays first in the pipe so `${PIPESTATUS[0]}` still captures the agent's exit code.
