---
id: CX-002
title: Context search implementation
status: todo
priority: medium
depends_on: [DM-004, BE-005]
---

Search functionality for the context library.

## Acceptance criteria

- Case-insensitive search over `title` and `content` fields
- Works with MongoDB text index or regex-based search (pick the simpler option for v1)
- Returns results ordered by relevance or recency
- Fast enough for interactive use (<200ms for a reasonable library size)
