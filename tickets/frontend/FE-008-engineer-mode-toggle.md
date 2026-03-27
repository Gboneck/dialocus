---
id: FE-008
title: Engineer mode toggle in thread UI
status: todo
priority: medium
depends_on: [FE-004, EM-001]
---

A switch in the thread header to toggle Engineer mode.

## Acceptance criteria

- Switch is visible in the thread header area
- Disabled (with tooltip/explanation) if parent project has no working directory
- Toggling on calls the backend to enable engineer mode on the thread
- Visual indicator when engineer mode is active (e.g., icon, color change)
- No separate confirmation — switch is the action
