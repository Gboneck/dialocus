---
id: SW-001
title: Desktop screenshot watcher
status: todo
priority: medium
---

Watch Neal's local Desktop folder for new screenshots and surface them as attachment candidates in the composer.

## Behavior

- Watch `~/Desktop` for new image files (PNG, JPG, etc.)
- When a new screenshot appears, notify the frontend that a new attachment candidate is available.
- The composer shows pending candidates with a preview and a remove button.
- The watcher does NOT prefill any prompt text.
- Attaching a screenshot means it gets sent with the next message as an attachment.

## Implementation notes

- Use `fs.watch` or `chokidar` on the backend to watch the directory.
- Notify the frontend via WebSocket or SSE.
- Only watch for new files created after the watcher starts (don't backfill existing files).

## Acceptance criteria

- New screenshots on Desktop appear as candidates in the composer within a few seconds
- Candidates can be dismissed (removed from the pending list)
- Dismissed candidates don't reappear
- Sending a message with an attached screenshot includes the image in the message
