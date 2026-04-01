# T-034: Add doc update instruction to tech-lead system prompt

## Goal
Add the ticket template reference and doc update requirement to the `--append-system-prompt` passed to Claude Code in tech-lead mode. This is the prompt injected directly into the agent's context — the right place for instructions to the dialocus chat agent, independent of any synced file.

## Work

In `packages/api/src/claude-runner.ts`, update the `modePrompt` for `tech-lead` mode (line ~44) to append the doc update instruction:

```ts
const modePrompt = mode === 'tech-lead'
  ? `You are in Tech Lead mode. You have read access to the full codebase. Read files as needed to answer questions and write precise specs.

When writing tickets, use docs/tickets/TEMPLATE.md as the base. The ## Doc Changes and ## Changes sections in the template are mandatory — the executing agent must fill in ## Changes before closing the ticket.`
  : 'You are in Product Design mode. Focus on product strategy, UX decisions, and analysis. Read code only when needed for context.'
```

## Notes
- This prompt is injected via `--append-system-prompt` on every Claude Code spawn in tech-lead mode
- The TEMPLATE.md file is created by T-033 — run T-033 first
- Do not touch the global claudeMdTemplate in MongoDB or any CLAUDE.md file
