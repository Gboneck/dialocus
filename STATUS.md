# Dialocus — Status

*Last updated: 2026-03-30*

## Current State
v2 complete. 79 commits on main, all on local repo (not pushed to GitHub).

## Recently Completed (T-001 through T-026)
- Project settings: subtabs (overview + context), dual-port server management, ticket queue UI
- Slim context docs for all 5 repos (overview + zoomed split)
- WebSocket + Redis chat infrastructure (survives disconnects, auto-reconnect)
- Tool activity streaming (shows tool name + input during Claude runs)
- Combined dev scripts for all repos
- Ticket editor modal (read/edit/rename/delete)
- Run tickets from UI (Run Next / Run All buttons)
- CodeMirror markdown editor for project docs
- Engineer mode → Tech Lead mode (specs, not code)
- PRODUCT.md + ENGINEERING.md generated

## Architecture
- Chat routes through `claude --print` CLI (Claude Max subscription, no API keys)
- WebSocket + Redis Streams for persistent chat (survives client disconnect)
- Per-turn ephemeral connections with Redis pub/sub relay
- Projects have fePort/bePort for dual dev server management

## What's Next
- Push to GitHub (old repo Lexome/dialocus still has ai-ticket-manager code)
- Redis dependency means deployment needs Redis instance
- Auto-update PRODUCT.md/ENGINEERING.md after ticket runs (living docs feature exists but ticket runner was stripped in v2 simplification)

## Not Deployed
Local only, accessible via localhost:3060/3061.
