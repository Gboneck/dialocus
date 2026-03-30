# Dialocus — Product Document

## Core Insight

A conversational IDE for Claude Code. Projects map to filesystem directories; threads are Claude CLI sessions with enforced permission boundaries. The app doesn't call any AI API — it spawns `claude` CLI processes and manages their lifecycle.

Single-user (Neal), local-only, no auth. Reachable from mobile via Tailscale.

---

## Thread Modes (Immutable After Creation)

Each thread locks into a mode at creation. Mode determines what Claude can do:

| | Engineer | Product Design |
|---|---|---|
| **Permission** | `bypassPermissions` | default |
| **Tools** | Read, Edit, Write, Bash, Glob, Grep | Read, Glob, Grep, Bash |
| **Intent** | Full code read/write/execute | Read-only analysis, specs, decisions |

Mode cannot be changed after thread creation. This is intentional — it's a safety boundary.

---

## Session Lifecycle

```
[First message in thread]
    → Spawn claude CLI with mode flags + project cwd
    → Extract session_id from stream events
    → Store on thread document

[Subsequent messages]
    → Spawn with --resume <sessionId>
    → Success: same session continues
    → Failure (session not found/expired):
        → Fetch full message history
        → Build recovery prompt (plain text replay)
        → Spawn fresh session (loses tool-use context)
        → Only one recovery attempt per message
```

**Invariant:** Resume failure detection relies on string matching ("session" + "not found"/"expired") in stderr. If Claude CLI changes these error strings, recovery silently stops working.

**Invariant:** Recovery replays conversation as plain text — tool calls and their results from the original session are lost.

**Invariant:** Client disconnect sends SIGTERM to the Claude process. Server shutdown kills all active processes.

---

## Data Model Relationships

```
Project (1) ──→ (many) Thread ──→ (embedded) Message[]
                                        ↑ append-only, no edit/delete

GlobalConfig (singleton) ──→ template + standards used during sync
```

**Project → filesystem:** Each project's `directory` field is the `cwd` for Claude CLI spawns. Code uses `project.workingDirectory ?? project.directory` (vestigial fallback — schema only defines `directory`).

**Project → docs:** PRODUCT.md and ENGINEERING.md live on the **filesystem**, not in MongoDB. Routes read/write files directly. DB stores zero doc content.

**Messages embedded in thread document:** Entire conversation is one MongoDB document. No pagination. Full history loads every fetch. Acceptable for single-user; would need extraction at scale.

**Cascade delete:** Deleting a project deletes all its threads. No archive, no undo.

**IDs:** All entities use app-level UUIDs (`id` field), not MongoDB ObjectIds. `_id` is stripped from API responses.

**Timestamps:** Stored as ISO datetime strings (not BSON dates). Lexicographic sort works but date-range queries would need conversion.

---

## Sync System

Manually triggered (not automatic). Assembles documentation from template + project files and writes to the project directory.

**Template placeholders** in `claudeMdTemplate`:
- `{{product.md}}` → project's PRODUCT.md from filesystem
- `{{engineering.md}}` → project's ENGINEERING.md from filesystem
- `{{frontend.md}}` → global frontendMd from DB
- `{{backend.md}}` → global backendMd from DB
- `{{tools}}` → formatted tool list or "No tools configured."

**Writes to:**
- `<projectDir>/CLAUDE.md` — assembled from template
- `<projectDir>/docs/standards/frontend.md` — if non-empty
- `<projectDir>/docs/standards/backend.md` — if non-empty

Creates directories recursively if missing.

---

## Integration Boundaries

### Claude CLI (only AI integration)
- Spawned via `spawn('claude', args, { cwd: projectDir })`
- Flags: `--output-format stream-json`, `--verbose`, `--resume <sessionId>`, mode-specific tool/permission flags, `--append-system-prompt`
- Stream events: `system` (session ID), `content_block_delta` (text), `assistant` (fallback full text), `error`, `result` (final session ID)
- **Coupling is high** — entirely dependent on CLI's streaming JSON format and error message strings

### MongoDB
- Database: `dialocus_v2`
- Collections: `projects`, `threads`, `global_config`
- Native driver, no ORM, queries inline in route handlers
- No explicit indexes created

### SSE Streaming
- Backend writes SSE format strings directly to `reply.raw` (bypasses Fastify response handling)
- Client manually parses SSE (can't use EventSource API because chat is POST, not GET)
- Handles partial lines and incomplete JSON in buffer

---

## What's Built

- Project and thread CRUD with cascade delete
- Real-time chat via Claude CLI with SSE streaming
- Two thread modes with enforced tool boundaries
- Session resume with automatic recovery
- Per-project doc editing (filesystem-backed)
- Global config: CLAUDE.md template, standards, tools
- Filesystem sync (manual trigger)
- Dark theme Slack-like UI, sidebar navigation

## What's Not Built

- Context library (attachments, search, per-message context)
- Screenshot watcher
- Agent spawning (agents launching agents)
- Provider switching (everything goes through Claude CLI)
- Thread memory compression
- Message editing/deletion, thread renaming
- File/image attachments in composer
- Cross-thread search
- Thread archiving
