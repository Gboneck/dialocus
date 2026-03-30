# T-017: Dual-port server management

## Goal
Upgrade project model from a single `port` field to separate `fePort` / `bePort` fields, with independent health monitoring and start/stop controls for each.

## Context

Each project runs two dev servers (frontend + backend) on known port pairs:
- Pactful — 3040 (FE) / 3041 (BE)
- Peerwise — 3050 (FE) / 3051 (BE)
- Dialocus — 3060 (FE) / 3061 (BE)
- QuickCam — 3070 (FE) / 3071 (BE)
- Divyer (studio) — 3010 (FE) / 3011 (BE)

Currently the project schema has a single optional `port` field, the API checks one port, and the UI shows one status dot. This needs to become two ports with two independent health indicators.

## Changes

### 1. Schema (`packages/shared/src/schemas/project.ts`)
- Replace `port: z.number().optional()` with `fePort: z.number().optional()` and `bePort: z.number().optional()`
- Update `UpdateProjectSchema` similarly — both fields optional and nullable

### 2. API routes (`packages/api/src/routes/server.ts`)

**GET `/api/projects/:id/server/status`**
- Check both `fePort` and `bePort` independently using the existing `checkPort()` function
- Return: `{ fe: { running: boolean, port: number | null }, be: { running: boolean, port: number | null } }`

**POST `/api/projects/:id/server/start`**
- Run `npm run dev` (not `npm start`) in the project's working directory
- Before spawning, kill any existing processes on both `fePort` and `bePort` using the `lsof` approach (this handles stale processes from tsx watch bugs)
- Then spawn the single `npm run dev` process which starts both servers
- Keep tracking the single child process in the Map as before

**POST `/api/projects/:id/server/stop`**
- Require at least one port configured
- Kill the tracked child process
- Also kill processes on both `fePort` and `bePort` via `lsof` (belt and suspenders)

### 3. Frontend (`packages/app/src/components/project-settings.tsx`)

**Port fields**: Replace the single "Port" input with two inputs: "FE Port" and "BE Port"

**Status display**: Show two status dots, one for FE and one for BE. Example layout:
```
FE :3060  [green dot]    BE :3061  [green dot]
```

**Button logic**:
- **Start** — always enabled (since it kills + restarts, useful for stale tsx watch)
- **Stop** — enabled when at least one of FE or BE is running

### 4. API client (`packages/app/src/api.ts`)
- Update `serverStatus` return type to match new response shape

### 5. Migration
- In the project update route or a one-time migration: if a document has `port` but not `fePort`/`bePort`, treat `port` as `bePort` (that's how it was used). Or just drop `port` — the existing projects can have their ports re-set via the UI.
- Preference: just drop `port`, set the values fresh. There are only 5 projects.

## Out of scope
- Per-repo `dev` scripts (separate tickets handle that)
- Adding `concurrently` or other deps to child repos
