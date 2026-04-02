# T-036: Dev server log capture and UI access

## Goal

When a project's dev server is started via dialocus, capture its output to a log file so developers can inspect it from the UI, and thread agents know where to find it.

## Work

### 1. Capture logs on server start (`packages/api/src/routes/server.ts`)

When the dev server is spawned:
- Ensure `<projectDir>/logs/` directory exists (create with `mkdir -p` or `fs.mkdirSync` with `recursive: true`)
- Open `<projectDir>/logs/dev-server.log` for writing (overwrite, not append — clear on each restart)
- Pass the open file descriptor as both stdout and stderr to the spawned process:
  ```ts
  const fd = fs.openSync(logPath, 'w')
  spawn('npm', ['run', 'dev'], {
    cwd: dir,
    stdio: ['ignore', fd, fd],
    detached: true,
    env: { ...process.env },
  })
  child.unref()
  fs.closeSync(fd) // parent closes its copy; child holds it open
  ```
- Store the log file path alongside the process in `devServerProcesses` (or a parallel Map `devServerLogPaths: Map<string, string>`) so it can be queried later

### 2. New API endpoint: read log (`packages/api/src/routes/server.ts`)

```
GET /api/projects/:id/server/logs
```

- Look up project, resolve `<projectDir>/logs/dev-server.log`
- Read and return file contents as plain text (or `{ content: string }`)
- Return `{ content: '' }` if the file doesn't exist (server hasn't been started yet)

### 3. UI: Logs button and modal (`packages/app/src/components/project-settings.tsx`)

In the server status section, add a **"Logs"** button next to the existing Start/Stop controls:
- Disabled when the server is not running (`serverStatus.fe.running === false && serverStatus.be.running === false`)
- On click: fetch `GET /api/projects/:id/server/logs`, open a modal displaying the content
- Modal: scrollable, monospace font, full log content loaded on open (no live streaming)
- Add a **Refresh** button inside the modal to re-fetch the log

Add a query/api helper for the new endpoint in `packages/app/src/api.ts`.

### 4. Thread agent prompt injection (`packages/api/src/claude-runner.ts`)

`runClaude()` receives `cwd` (the project directory). It needs to know if the dev server is currently running for that project.

- Export a function from `server.ts` like `getDevServerLogPath(projectId: string): string | null` that returns the log path if a process is tracked for that project, or `null` otherwise
- In `runClaude()`, accept an optional `devServerLogPath?: string` parameter
- In `buildClaudeArgs()`, if `devServerLogPath` is provided, append to the user prompt (before the DEV_FLOW_REMINDER):
  ```
  App is running. Combined dev server logs (frontend and backend output interleaved) are available at <devServerLogPath>. The file may be large — grep or tail is recommended.
  ```
- In the chat route (`packages/api/src/routes/chat.ts`), look up the project's `devServerLogPath` before calling `runClaude()` and pass it through

---

## Doc Changes

**ENGINEERING.md** — add a note that dev server stdout+stderr are captured to `logs/dev-server.log` on start, and that `runClaude()` accepts an optional log path injected into the agent prompt.

**ENGINEERING_ZOOMED.md** — document: `devServerLogPaths` map, the fd-passing pattern, the `getDevServerLogPath` export, and the prompt injection point in `buildClaudeArgs`.

**PRODUCT.md** — no change needed.

**PRODUCT_ZOOMED.md** — no change needed.

## Changes

- `packages/api/src/routes/server.ts`: Added `devServerLogPaths` Map, `getDevServerLogPath` export, fd-passing log capture on server start, `GET /api/projects/:id/server/logs` endpoint
- `packages/api/src/claude-runner.ts`: Added `devServerLogPath` to `RunClaudeOptions` and `buildClaudeArgs`; prompt note injected between user content and `DEV_FLOW_REMINDER`
- `packages/api/src/routes/chat.ts`: Imports `getDevServerLogPath`, passes result to `runClaude`
- `packages/app/src/api.ts`: Added `projectsApi.serverLogs`
- `packages/app/src/components/project-settings.tsx`: Logs button + modal with Refresh in dev server controls section
- `ENGINEERING.md`: Added dev server logs entry to key subsystems
- `ENGINEERING_ZOOMED.md`: Full section documenting the fd pattern, maps, export, and prompt injection
