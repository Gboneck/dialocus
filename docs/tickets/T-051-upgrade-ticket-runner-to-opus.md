# T-051: Upgrade dialogue agent and ticket runner to opus 4-8

## Goal

Move every Claude invocation we control to `claude-opus-4-8` (the newest Opus). Today the dialogue agent runs on `claude-opus-4-7` and the ticket runner still runs on `sonnet`. The user wants both flows on opus 4-8.

Two files in scope:

1. **`packages/api/src/claude-runner.ts`** — powers in-app chat threads and conversation summarization. Currently hardcoded to `claude-opus-4-7` at two sites.
2. **`scripts/run-tickets.sh`** — spawns the coding, QA, and handoff-recovery agents that execute tickets. Currently hardcoded to `sonnet` at four sites. Dialocus owns the canonical copy of this script and distributes it to managed projects on each run (T-046), so this single edit propagates to peerwise, quickcam, pactful, studio, and lexome automatically. No changes in other repos.

Model ID — use the exact string `claude-opus-4-8`. Do not use a shorthand like `opus`.

## Work

### 1. `packages/api/src/claude-runner.ts`

Use `replace_all` on the exact string `'--model', 'claude-opus-4-7',` → `'--model', 'claude-opus-4-8',`.

Both occurrences (line 57 in `buildClaudeArgs`, line 330 in `summarizeMessages`) use the same substring and no other uses exist in the file. Verify after editing: `grep -n "claude-opus" packages/api/src/claude-runner.ts` should show two lines, both `claude-opus-4-8`, and `grep -n "claude-opus-4-7" packages/api/src/claude-runner.ts` should return nothing.

### 2. `scripts/run-tickets.sh`

Use `replace_all` on the exact string `--model sonnet` → `--model claude-opus-4-8`.

All four occurrences (lines 277, 375, 408, 485 — QA agent, primary coding agent, handoff recovery fallback, QA retry coding agent) use the same substring and no other uses of `--model` exist in the file. Verify after editing: `grep -n -- "--model" scripts/run-tickets.sh` should show four lines, all `--model claude-opus-4-8`.

No other changes. Do not touch any other file. Do not alter flags, prompts, or logic. Do not change the model anywhere else in the codebase (the legacy `claude-sonnet-4-20250514` fallback in `packages/api/dist/providers/anthropic.js` is a built artifact for unused code — leave it alone).

---

## Doc Changes

No architecture or behavior change — model string update only. PRODUCT.md, PRODUCT_ZOOMED.md, ENGINEERING.md, and ENGINEERING_ZOOMED.md do not need updates: none of them name a specific model version that would now be stale. (If you find one that does while editing, fix it; otherwise no doc work.)

## QA Flows

N/A — no user-facing behavior changes. Verification is the two `grep` checks described in the Work section.

## Changes

<!-- Required: fill this in before closing the ticket -->
