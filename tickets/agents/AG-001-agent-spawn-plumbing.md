---
id: AG-001
title: Basic agent spawn plumbing
status: todo
priority: low
depends_on: [EM-001]
---

Basic infrastructure for an agent to spawn sub-agents.

## Scope for v1

- Keep this simple. The primary use case is engineer mode spawning a coding agent.
- Plumbing should allow a running agent to request spawning another agent with a specific task.
- v1 does not need complex orchestration, parallel agent management, or inter-agent communication beyond parent-child.

## Acceptance criteria

- A function/interface for spawning a sub-agent with: task description, working directory, context
- Parent agent can receive the sub-agent's output
- No UI for sub-agent management in v1 — this is backend infrastructure only
- Logging of agent spawn events for debugging

## Notes

- This is foundational plumbing. Keep the interface minimal so it can be extended later without breaking changes.
