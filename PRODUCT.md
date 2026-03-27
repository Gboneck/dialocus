# Dialocus — Product Document (v1)

## What it is

A single-user local web app that gives Neal a Slack-like interface for managing AI conversations organized by project. Runs on Neal's machine, reachable from mobile over Tailscale.

## Core concepts

### Projects
- Top-level container. Has a name, optional working directory, default text contexts, and a list of threads.
- Some projects are idea spaces (no working directory) — these cannot use Engineer mode.
- Repo-backed projects have exactly one working directory, owned by the project (not the thread).

### Threads
- Lightweight conversations within a project. Easy to create, usually short-lived.
- Close = delete in v1 (no archive).
- Feed shows only Neal's and agent messages — no noisy system events.

### Contexts
- Plain text documents stored in a global searchable library.
- Search works over title and contents.
- Contexts attach in two places: project settings (defaults) and thread creation.
- No per-message context selection in v1.

### Thread memory
- Durable. Gets compressed after passing a size threshold.
- Raw history remains; active working memory is compressed for long-thread usability.
- Compression is internal behavior, not a user-facing feed event.

### Engineer mode
- A routing mode (not just a text context). Represented as a switch on the thread.
- Can be enabled later on an existing thread — passes existing history and contexts through.
- Requires parent project to have a working directory.
- Can read code, answer technical questions, and make code changes.
- No approval gate before edits land.

### Providers
- Two providers: Anthropic and OpenAI.
- Provider choice is global (for outage handling).
- General threads → active provider's normal chat stack.
- Engineer threads → active provider's coding agent stack (Claude Code / Codex).

### Screenshot watcher
- Watches Neal's local Desktop folder for new screenshots.
- Adds them into the composer as attachment candidates.
- Does not prefill prompt text.

### Agent spawning
- System supports an agent spawning other agents when needed.
- v1 keeps this simple — basic plumbing only.

## Non-goals for v1
- Multi-user, auth, permissions.
- Per-message context attachment.
- Thread archiving.
- Complex agent orchestration.
- Deployment beyond local machine + Tailscale.

## UI
- Minimal Slack clone layout: projects on the left sidebar, selected thread feed on the right, composer at the bottom.
