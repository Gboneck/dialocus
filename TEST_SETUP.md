# TEST_SETUP.md — QA Agent Setup for Dialocus

## Running the App

Dialocus requires `pnpm dev` to be running from the repo root. This starts two servers:
- API server on `http://localhost:3061`
- Frontend on `http://localhost:3060`

Open the app at `http://localhost:3060`.

## Authentication

There is no login. The app is unauthenticated — users land directly on the main UI with no credentials required.

## Navigating Key Areas

- **Projects list** — the landing page at `/` shows all projects. Click a project to open it.
- **Creating a project** — there is a "New Project" button on the projects list page. Provide a name and a directory path on disk.
- **Opening a thread** — inside a project, the left sidebar lists threads. Click a thread to open it, or create a new one with the "New Thread" button.
- **Sending a message** — type in the composer at the bottom of the thread view and press Enter or click Send.

## QA Notes

- **Persistence** — the app connects to MongoDB at `localhost:27017`. Test data (projects, threads, messages) persists between sessions. Clean up manually if needed.
- **Agent response time** — sending a message spawns a `claude` CLI child process. Responses may take several seconds to begin streaming. Wait for the stream to complete before asserting final state.
- **Hot reload** — the frontend hot-reloads on file changes; UI updates appear without a full restart.
- **Dev server** — projects can start a dev server (runs the project's own development server). This is separate from the dialocus app itself and is managed from project settings.
