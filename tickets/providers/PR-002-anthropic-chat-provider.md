---
id: PR-002
title: Anthropic chat provider implementation
status: todo
priority: high
depends_on: [PR-001]
---

Implement the Anthropic provider's `chat` method using the Claude API.

## Acceptance criteria

- Uses the Anthropic SDK (`@anthropic-ai/sdk`)
- Sends messages with system prompt constructed from resolved contexts
- Streams the response back
- Handles API errors gracefully (rate limits, auth failures)
- API key read from environment variable
