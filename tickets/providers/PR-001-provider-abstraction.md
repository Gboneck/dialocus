---
id: PR-001
title: Provider abstraction and switching
status: todo
priority: high
---

Abstract the AI provider layer so general chat and engineer mode can route to the correct backend.

## Design

- Two providers: `anthropic` and `openai`
- Global setting for active provider, stored server-side (simple config or DB)
- Provider interface:
  - `chat({ messages, contexts })` → streaming response (for general threads)
  - `codeAgent({ messages, contexts, workingDirectory })` → streaming response (for engineer threads)
- Each provider implements this interface with the appropriate SDK calls.

## Acceptance criteria

- Provider interface defined
- Anthropic provider: uses Claude API for chat, Claude Code for code agent
- OpenAI provider: uses GPT API for chat, Codex for code agent
- Global provider setting readable and writable via API (`GET/PUT /api/settings/provider`)
- Switching provider takes effect on the next message (no in-flight disruption)
