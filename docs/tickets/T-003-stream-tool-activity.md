# T-003: Stream Tool Activity to Frontend

## Problem
When Claude uses tools (reading files, running commands, editing), the user sees nothing — just a blank streaming state. Responses that take 60+ seconds appear frozen. Most of that time is silent tool execution.

## Solution
Forward tool-use events from Claude CLI stream as SSE events. Frontend renders a temporary status line showing what Claude is doing. Status disappears once the assistant message arrives.

## Changes

### 1. Backend — forward tool events (`packages/api/src/routes/chat.ts`)

In `handleStreamEvent()`, handle additional event types from Claude CLI's `stream-json` output:

- **`content_block_start`** where `content_block.type === "tool_use"`: Extract tool name and input. Send SSE event:
  ```
  event: tool-activity
  data: {"tool": "Read", "input": "packages/api/src/routes/chat.ts", "status": "running"}
  ```

- **`content_block_stop`** after a tool_use block: Send SSE event:
  ```
  event: tool-activity
  data: {"tool": "Read", "status": "done"}
  ```

Format the input for display — extract the most useful field per tool:
- `Read` / `Write` / `Edit` → file path
- `Bash` → command (truncated to ~80 chars)
- `Glob` → pattern
- `Grep` → pattern

### 2. Frontend — render status line (`packages/app/src/components/message-panel.tsx`)

Add state for current tool activity. When `tool-activity` SSE events arrive:
- Show a small status line below the streaming content area (e.g., "Reading chat.ts...")
- Update on each new `tool-activity` event
- Clear entirely when `assistant-message` or `done` event arrives

Keep it minimal:
- Single line of text, muted styling
- No history of past tool calls
- No collapsible sections or tool output display
- Just: `"[ToolName] file/command..."` while active, gone when done

### 3. SSE parsing update

The frontend SSE parser in message-panel.tsx needs to handle the new `tool-activity` event type alongside existing `assistant-chunk`, `error`, `user-message`, and `done` events.

## Out of Scope
- Showing tool output/results
- Persisting tool activity in message history
- Rendering tool calls as part of the conversation (Claude.ai style)
- Any changes to how tools are configured or spawned

## Verification
- Send a message that triggers tool use (e.g., "read the chat.ts file")
- User should see "Reading packages/api/src/routes/chat.ts..." while Claude reads
- Status should disappear once the text response starts streaming
- No visible change for messages that don't trigger tool use
