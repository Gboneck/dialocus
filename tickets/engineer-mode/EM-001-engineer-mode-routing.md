---
id: EM-001
title: Engineer mode routing logic
status: todo
priority: high
depends_on: [DM-002, PR-001]
---

Backend logic that routes messages differently when a thread has engineer mode enabled.

## Behavior

- When `engineerMode` is false: send messages to the active provider's normal chat stack.
- When `engineerMode` is true: send messages to the active provider's coding agent stack.
  - Anthropic → Claude Code
  - OpenAI → Codex
- When switching into engineer mode on an existing thread, pass the full thread history and attached contexts to the coding agent.

## Acceptance criteria

- Message handler checks `thread.engineerMode` and routes accordingly
- Coding agent receives: thread history, project contexts, thread contexts, project working directory
- No approval gate — edits land directly
- Error handling: if coding agent stack is unavailable, return a clear error (don't fall back silently to chat)
