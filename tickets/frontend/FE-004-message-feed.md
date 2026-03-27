---
id: FE-004
title: Message feed
status: todo
priority: high
depends_on: [FE-001, BE-004]
---

The main content area showing messages for the selected thread.

## Acceptance criteria

- Displays user and assistant messages in chronological order
- Auto-scrolls to bottom on new messages
- Supports streaming assistant responses (shows text as it arrives)
- Renders markdown in assistant messages
- Shows image attachments inline
- No system/operational events in the feed
