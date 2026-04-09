# T-040: QA Flows section in ticket template + TEST_SETUP.md for dialocus

## Goal

Add a `## QA Flows` section to the ticket template so every ticket can specify browser test flows for the QA runner. Create `TEST_SETUP.md` at the dialocus repo root so the QA agent knows how to access the running app.

This is groundwork for T-041, which wires up the actual test loop in `run-tickets.sh`.

## Work

### 1. Update `docs/tickets/TEMPLATE.md`

Add a `## QA Flows` section after `## Doc Changes`. It should include:

- A clear comment (HTML comment or preamble text) stating that this section is **for the QA runner agent, not for you to implement**. The coding agent must not write test files, test utilities, or test infrastructure based on this section. It describes browser flows that will be verified by a separate gstack agent after implementation.
- Placeholder guidance on format: a bulleted list of user-facing flows written in plain English (e.g. "User can open a thread and send a message, response streams in"). No step/expected pairs, just flow descriptions.
- A note that if the ticket has no meaningful browser-verifiable behavior, this section can say "N/A".

The section should come after `## Doc Changes` and before `## Changes`.

### 2. Create `TEST_SETUP.md` at repo root

This file tells the QA agent how to access and authenticate with dialocus. It is plain prose — no machine-parseable fields. The script derives the server URL from `fePort` stored in MongoDB project settings (see T-041).

**Setup steps** — plain English description of:
- That dialocus requires `pnpm dev` to be running (API on `:3061`, frontend on `:3060`)
- How to open the app in a browser (`http://localhost:3060`)
- That there is no login — the app is unauthenticated, users just land on the main UI
- How to navigate to key areas: projects list, creating a project, opening a thread

**QA notes** — anything a QA agent needs to know to test effectively:
- The app connects to MongoDB at `localhost:27017`; test data persists between sessions
- Threads spawn `claude` CLI as a child process — messages may take several seconds to respond
- The dev server hot-reloads, so UI changes appear without restart

---

## Doc Changes

**PRODUCT.md** — no change needed.

**PRODUCT_ZOOMED.md** — no change needed.

**ENGINEERING.md** — no change needed.

**ENGINEERING_ZOOMED.md** — no change needed.

This ticket only adds documentation and template files; it does not change system behavior.

## Changes

- `docs/tickets/TEMPLATE.md` — added `## QA Flows` section between `## Doc Changes` and `## Changes`, with HTML comment clarifying it's for the QA runner (not the coding agent), placeholder format guidance, and N/A escape hatch
- `TEST_SETUP.md` — created at repo root; covers how to run the app, authentication (none), navigation to key areas, and QA notes (persistence, response time, hot reload)
