# T-020: Add combined dev script to pactful

## Goal
Add a `"dev"` script to pactful's root `package.json` that starts both FE and BE concurrently.

## Context
- Repo: `/Users/neal/workspace/pactful`
- Package manager: npm (monorepo with workspaces)
- FE: `npm run dev -w packages/app` (port 3040) — currently `"dev:app"`
- BE: `npm run dev -w packages/api` (port 3041) — currently `"dev:api"`

## Changes

### 1. Install concurrently
```
npm install -D concurrently
```

### 2. Update root `package.json` scripts
```json
{
  "dev": "concurrently -k -n fe,be -c cyan,yellow \"npm run dev:fe\" \"npm run dev:be\"",
  "dev:fe": "npm run dev -w packages/app",
  "dev:be": "npm run dev -w packages/api"
}
```

Keep `dev:api` and `dev:app` as aliases if they exist, but add the standardized `dev:fe` / `dev:be` names plus the combined `dev`.

## Important
- This is a cross-repo operation: the ticket runs from dialocus but writes to `/Users/neal/workspace/pactful`
