# T-018: Add combined dev script to peerwise

## Goal
Add a `"dev"` script to peerwise's root `package.json` that starts both FE and BE concurrently.

## Context
- Repo: `/Users/neal/workspace/peerwise`
- Package manager: npm
- Structure: flat repo (not a monorepo)
- FE: `vite` (port 3050) — currently the `"dev"` script
- BE: `tsx --env-file=.env watch server/index.ts` (port 3051) — currently `"dev:server"`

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
  "dev:be": "tsx --env-file=.env watch server/index.ts"
}
```

The `-k` flag kills all processes when one exits. `-n` and `-c` add colored labels so you can tell which output is from which server.

Note: rename the existing `"dev"` to `"dev:fe"` and `"dev:server"` to `"dev:be"` for consistency across all repos.

## Important
- This is a cross-repo operation: the ticket runs from dialocus but writes to `/Users/neal/workspace/peerwise`
