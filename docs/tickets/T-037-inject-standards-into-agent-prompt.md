# T-037: Enforce Standards Reading in Tech-Lead Prompt

## Goal

The tech-lead agent (me) is writing ticket specs that violate FRONTEND.md — e.g. prescribing `useState` — because the instruction to read standards exists in CLAUDE.md but isn't being followed reliably. Two changes to `packages/api/src/claude-runner.ts` will make standards-reading explicit and mandatory, and tighten the dialogue-before-tickets rule.

## Work

In `packages/api/src/claude-runner.ts`:

**1. Update `DEV_FLOW_REMINDER`** (currently line 24):

Current:
```ts
const DEV_FLOW_REMINDER = `[Remember: dialogue first, then tickets. You spec, you don't implement. Save tickets to docs/tickets/.]`
```

Replace with:
```ts
const DEV_FLOW_REMINDER = `[Remember: ALWAYS conduct a dialogue with the user before writing a ticket. The only time to skip dialogue is if explicitly instructed by the user. You spec, you don't implement. Save tickets to docs/tickets/.]`
```

**2. Update the tech-lead system prompt** (currently lines 62–65):

Current:
```ts
const modePrompt = mode === 'tech-lead'
  ? `You are in Tech Lead mode. You have read access to the full codebase. Read files as needed to answer questions and write precise specs.

When writing tickets, use docs/tickets/TEMPLATE.md as the base. The ## Doc Changes and ## Changes sections in the template are mandatory — the executing agent must fill in ## Changes before closing the ticket.`
```

Replace with:
```ts
const modePrompt = mode === 'tech-lead'
  ? `You are in Tech Lead mode. You have read access to the full codebase. Read files as needed to answer questions and write precise specs.

Before speccing any work, read STANDARDS.md in full. Before speccing any UI work, also read FRONTEND.md in full. Do not write a ticket without having done this.

When writing tickets, use docs/tickets/TEMPLATE.md as the base. The ## Doc Changes and ## Changes sections in the template are mandatory — the executing agent must fill in ## Changes before closing the ticket.`
```

No other changes.

---

## Doc Changes

No doc changes needed — prompt wording change only, no product or engineering architecture impact.

## Changes

- Updated `DEV_FLOW_REMINDER` in `packages/api/src/claude-runner.ts` to require explicit dialogue before writing tickets, with an exception only when the user explicitly instructs otherwise.
- Updated `modePrompt` for `tech-lead` mode to mandate reading `STANDARDS.md` before speccing any work, and `FRONTEND.md` before speccing any UI work.
