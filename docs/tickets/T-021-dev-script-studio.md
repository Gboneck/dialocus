# T-021: Add combined dev script to studio (divyer)

## Goal
Add a combined `"dev"` script to studio's root `package.json` that starts both FE and BE concurrently.

## Context
- Repo: `/Users/neal/workspace/studio`
- Package manager: npm
- Structure: flat repo (not a monorepo)
- FE: `vite` (port 3010) — currently the `"dev"` script
- BE: `tsx watch server/index.ts` (port 3011) — currently `"dev:server"`
- Note: there is an existing `"start"` script for production (`NODE_ENV=production node dist-server/server/index.js`) — do not touch it

## Changes

### 1. Install concurrently
```
npm install -D concurrently
```

### 2. Update `package.json` scripts
```json
{
  "dev": "concurrently -k -n fe,be -c cyan,yellow \"npm run dev:fe\" \"npm run dev:be\"",
  "dev:fe": "vite",
  "dev:be": "tsx watch server/index.ts"
}
```

Rename existing `"dev"` to `"dev:fe"` and `"dev:server"` to `"dev:be"` for consistency across all repos.

## Important
- This is a cross-repo operation: the ticket runs from dialocus but writes to `/Users/neal/workspace/studio`
- Do NOT modify the existing `"start"` script (it's for production)
