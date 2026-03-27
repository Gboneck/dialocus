---
id: PR-003
title: OpenAI chat provider implementation
status: todo
priority: medium
depends_on: [PR-001]
---

Implement the OpenAI provider's `chat` method using the OpenAI API.

## Acceptance criteria

- Uses the OpenAI SDK
- Sends messages with system prompt constructed from resolved contexts
- Streams the response back
- Handles API errors gracefully
- API key read from environment variable
