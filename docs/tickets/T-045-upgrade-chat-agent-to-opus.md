# T-045: Upgrade chat agent model to opus

## Goal
Update both Claude CLI invocations in `claude-runner.ts` to use `claude-opus-4-7` instead of `sonnet`.

## Work

In `packages/api/src/claude-runner.ts`:

1. Line 57: change `'--model', 'sonnet'` to `'--model', 'claude-opus-4-7'`
2. Line 330: change `'--model', 'sonnet'` to `'--model', 'claude-opus-4-7'`

No other changes.

---

## Doc Changes

No architecture or behavior changes — model string update only. No doc updates needed.

## QA Flows

N/A — no user-facing behavior changes.

## Changes

- `packages/api/src/claude-runner.ts` — changed `'--model', 'sonnet'` to `'--model', 'claude-opus-4-7'` at lines 57 and 330
