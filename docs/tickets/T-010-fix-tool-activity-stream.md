# T-010: Fix Tool Activity Streaming

## Problem
T-003 added tool-activity streaming but it doesn't work — users only ever see "Thinking..." and never see what Claude is actually doing (e.g., "Reading chat.ts...").

Two bugs in `packages/api/src/claude-runner.ts`:

1. **Tool input is always empty.** At `content_block_start`, the Claude streaming API sends `input: {}`. The actual input (file paths, commands) arrives incrementally via `content_block_delta` events with `delta.type === "input_json_delta"`. The code never accumulates these deltas, so `formatToolInput()` always gets `{}` and returns `''`.

2. **`content_block_stop` clears activity for text blocks too.** Line 277 fires for every content block type. When a text block finishes streaming, it sends `status: 'done'` and clears the tool activity — even during tool execution.

## Solution

Fix `handleStreamEvent()` in `packages/api/src/claude-runner.ts` to properly track tool-use blocks and accumulate input.

### Changes to `claude-runner.ts`

Add tracking state above or within the handler (e.g., module-level or passed through):
- `currentBlockType: string | null` — tracks whether the active content block is `tool_use` or `text`
- `currentToolName: string` — the tool name from `content_block_start`
- `inputJsonChunks: string` — accumulates `input_json_delta` text

**On `content_block_start` with `type === "tool_use"`:**
- Set `currentBlockType = 'tool_use'`
- Store `currentToolName = event.content_block.name`
- Reset `inputJsonChunks = ''`
- Emit `tool-activity` immediately with just the tool name (e.g., `{ tool: 'Read', input: '', status: 'running' }`) — this gives instant feedback like "Running Read..."

**On `content_block_start` with `type === "text"`:**
- Set `currentBlockType = 'text'`

**On `content_block_delta` with `delta.type === "input_json_delta"`:**
- Append `delta.partial_json` to `inputJsonChunks`
- Try to parse the accumulated JSON. If parseable, format the input with `formatToolInput()` and emit an updated `tool-activity` event with the formatted input (e.g., `{ tool: 'Read', input: 'packages/api/src/routes/chat.ts', status: 'running' }`)
- It's fine to emit multiple updates — the frontend just overwrites the display string

**On `content_block_stop`:**
- Only emit `tool-activity` with `status: 'done'` if `currentBlockType === 'tool_use'`
- Reset `currentBlockType = null`

### State management approach

Since `handleStreamEvent` is called per-line from the stdout handler, and a single `runClaude` call processes one stream, the tracking state should be local to the `spawnProcess` closure — declare the variables alongside `buffer`, `fullAssistantText`, etc. (around line 116). Pass them into `handleStreamEvent` or make it a closure that captures them.

### No frontend changes needed

The frontend already handles `tool-activity` events correctly — `useThreadSocket.ts` parses them (line 70-72), `message-panel.tsx` manages state, and `message-feed.tsx` renders. The problem is entirely that the backend never sends meaningful data.

## Verification
- Send a message that triggers tool use (e.g., "read the CLAUDE.md file")
- During processing, UI should show "Reading /path/to/CLAUDE.md..." (not just "Thinking...")
- When Claude runs a bash command, should show the command
- Status should update as Claude switches between tools
- Status should clear when done
- Messages that don't trigger tools should still show "Thinking..." as before
