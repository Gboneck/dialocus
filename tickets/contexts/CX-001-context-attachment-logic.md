---
id: CX-001
title: Context attachment logic
status: todo
priority: high
depends_on: [DM-004, DM-002]
---

Logic for resolving which contexts are active for a given thread/message.

## Behavior

- Contexts can be attached in two places:
  1. Project settings → `defaultContextIds` (applied to all threads in the project)
  2. Thread creation → `contextIds` (per-thread)
- When sending a message, resolve the effective context set: union of project defaults + thread contexts.
- Inject resolved context text into the prompt sent to the provider.
- No per-message context selection in v1.

## Acceptance criteria

- Function that takes a thread and returns the full resolved context text
- Handles missing/deleted contexts gracefully (skip, don't error)
- Context text is prepended to the conversation when calling the provider
