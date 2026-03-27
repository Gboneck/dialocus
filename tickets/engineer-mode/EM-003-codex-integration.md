---
id: EM-003
title: Codex integration
status: todo
priority: medium
depends_on: [EM-001]
---

Integrate OpenAI Codex as the coding agent for OpenAI provider in engineer mode.

## Acceptance criteria

- Can spawn a Codex session scoped to a project's working directory
- Passes thread history and contexts
- Streams responses back to the message feed
- Code changes applied directly (no approval gate)

## Notes

- Lower priority than Claude Code integration — Anthropic is likely the primary provider
