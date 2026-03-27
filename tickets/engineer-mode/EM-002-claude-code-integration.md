---
id: EM-002
title: Claude Code integration
status: todo
priority: high
depends_on: [EM-001]
---

Integrate Claude Code as the coding agent for Anthropic provider in engineer mode.

## Acceptance criteria

- Can spawn a Claude Code session scoped to a project's working directory
- Passes thread history and contexts as initial context
- Streams responses back to the message feed
- Code changes are applied directly to the working directory (no approval gate)
- Session state persists across messages within the same thread

## Open questions

- What is the best way to programmatically invoke Claude Code? CLI subprocess vs SDK?
