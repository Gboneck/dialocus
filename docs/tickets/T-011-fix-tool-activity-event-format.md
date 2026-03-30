# T-011: Fix Tool Activity — Correct CLI Event Format

## Problem
T-010 attempted to fix tool activity streaming but targeted the wrong event format. The code listens for raw Anthropic API streaming events (`content_block_start`, `content_block_delta`, `content_block_stop`) which the Claude CLI **never emits**.

The CLI's `--output-format stream-json` emits higher-level events:

```
{"type":"system", "subtype":"init", ...}
{"type":"assistant", "message":{"content":[{"type":"tool_use","name":"Read","input":{"file_path":"..."}}]}}
{"type":"user", "message":{"content":[{"type":"tool_result","tool_use_id":"...","content":"..."}]}}
{"type":"assistant", "message":{"content":[{"type":"text","text":"Here's what I found..."}]}}
{"type":"result", "subtype":"success", ...}
```

Key facts:
- Tool name and **full input** are available immediately in the `assistant` event's `tool_use` content block
- Tool completion is signaled by the subsequent `user` event containing `tool_result`
- There are no `content_block_start/delta/stop` events at all
- Text also arrives as complete `assistant` events, not streamed token-by-token

## Changes

### `packages/api/src/claude-runner.ts`

**Remove dead code:**
- Remove `toolState` variable and its type (line 127)
- Remove `toolState` from `handleStreamEvent` parameters
- Remove the `content_block_start` handler (lines 252-260)
- Remove the `input_json_delta` handler inside `content_block_delta` (lines 269-280)
- Remove the `content_block_stop` handler (lines 283-288)

**Add tool activity from `assistant` events:**

In `handleStreamEvent`, when processing `event.type === 'assistant'` events, scan `event.message.content` for `tool_use` blocks:

```
if (event.type === 'assistant' && event.message?.content) {
  for (const block of event.message.content) {
    if (block.type === 'tool_use') {
      const tool = block.name ?? 'Tool'
      const input = formatToolInput(tool, block.input)
      publishEvent(turnKey, 'tool-activity', { tool, input, status: 'running' })
    }
  }
}
```

**Clear tool activity on tool result:**

Add a handler for `user` events containing tool results:

```
if (event.type === 'user' && event.message?.content) {
  const hasToolResult = Array.isArray(event.message.content)
    && event.message.content.some(b => b.type === 'tool_result')
  if (hasToolResult) {
    publishEvent(turnKey, 'tool-activity', { status: 'done' })
  }
}
```

**Keep existing text extraction from `assistant` events** — the `onFullText` handler already works correctly with this event format.

### No frontend changes needed

The frontend correctly handles `tool-activity` events already. The `onToolActivity` callback in `message-panel.tsx` builds the label from tool + input and clears on `done`.

## Out of Scope
- Token-by-token text streaming (the CLI doesn't support it in `stream-json` mode — text arrives as complete assistant messages, which is fine for now)
- Multiple concurrent tool calls in a single assistant event (handle them sequentially — emit one `tool-activity` per tool_use block)

## Verification
- Send a message that triggers tool use (e.g., "read the CLAUDE.md file")
- UI should show "Read /path/to/CLAUDE.md" while the tool executes (not just "Thinking...")
- When Claude runs Bash, should show the command
- Status should clear once tool result arrives
- Simple text responses (no tools) should still work normally
