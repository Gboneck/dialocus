# T-031: Thread delete — remove confirm dialog

## Problem

Thread deletion calls `window.confirm()`, a native browser dialog. This is a poor UX for a low-risk, easily reversible action (threads can be recreated). It blocks the UI and feels jarring.

## Decision

Thread deletion does not require confirmation. Delete immediately on click. The cost of accidental deletion is low — the thread is gone but no data loss occurs that can't be recovered.

## Scope

`packages/app/src/components/project-sidebar.tsx` — thread delete button only.

This change is folded into T-030 since they touch the same button. If T-030 runs first, this is already done. If running standalone, remove the `if (confirm(...))` wrapper from the thread delete `onClick` and call `deleteThreadMutation.mutate(thread.id)` directly.

## Before

```tsx
onClick={(e) => {
  e.stopPropagation()
  if (confirm(`Delete "${thread.title}"?`)) {
    deleteThreadMutation.mutate(thread.id)
  }
}}
```

## After

```tsx
onClick={(e) => {
  e.stopPropagation()
  deleteThreadMutation.mutate(thread.id)
}}
```

## Notes

- No other changes. No toast needed (the thread disappears from the list — that is the feedback).
- If T-030 is already applied, this ticket is a no-op.
