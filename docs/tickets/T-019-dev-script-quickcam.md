# T-019: Add combined dev script to quickcam

## Goal
Add a `"dev"` script to quickcam's root `package.json` that starts both FE and BE concurrently.

## Context
- Repo: `/Users/neal/workspace/quickcam`
- Package manager: pnpm (monorepo with workspaces)
- FE: `pnpm --filter @quickcam/app dev` (port 3070) — currently `"dev:app"`
- BE: `pnpm --filter @quickcam/api dev` (port 3071) — currently `"dev:api"`

## Changes

### Update root `package.json` scripts
```json
{
  "dev": "pnpm --parallel -r run dev",
  "dev:fe": "pnpm --filter @quickcam/app dev",
  "dev:be": "pnpm --filter @quickcam/api dev"
}
```

This follows the exact same pattern as dialocus. Keep `dev:api` and `dev:app` as aliases if they exist, but add the standardized `dev:fe` / `dev:be` names plus the combined `dev`.

No new dependencies needed — pnpm's `--parallel` flag handles concurrency.

## Important
- This is a cross-repo operation: the ticket runs from dialocus but writes to `/Users/neal/workspace/quickcam`
