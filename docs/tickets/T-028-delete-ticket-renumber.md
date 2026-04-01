# T-028: Delete ticket from queue with renumber

## Problem
Deleting a ticket from the queue leaves a numbering gap. If T-003 is deleted, T-004 and T-005 remain unchanged. Subsequent **pending** tickets should be renumbered to close the gap.

## Scope
Modify the existing `DELETE /api/projects/:id/tickets/:filename` endpoint. No new endpoints or UI changes needed — the delete button already exists in the ticket editor modal.

## Behavior

When a ticket is deleted:

1. **Delete the ticket file** from `docs/tickets/` (already works)
2. **Remove it from `queue.txt`** (already works)
3. **Renumber subsequent pending tickets** — only tickets that are:
   - Listed **after** the deleted ticket in `queue.txt`
   - **Not** marked as completed (no ✅ prefix)

   For each such ticket:
   - Rename the `.md` file on disk (e.g., `T-005-foo.md` → `T-004-foo.md`)
   - Update the filename in `queue.txt` to match

4. **Completed tickets are never renumbered** — their numbers are frozen

## Example

Before deleting T-003:
```
✅ T-001-setup.md
✅ T-002-auth.md
T-003-upload.md        ← deleting this
T-004-search.md
✅ T-005-deploy.md
T-006-notifications.md
```

After:
```
✅ T-001-setup.md
✅ T-002-auth.md
T-003-search.md        ← was T-004, renumbered
✅ T-005-deploy.md     ← completed, unchanged
T-005-notifications.md ← was T-006, renumbered to fill gap (skips T-004 because T-005 is taken by completed ticket)
```

Wait — that creates a collision. Let me reconsider.

### Renumbering strategy

Simpler approach: renumber pending tickets sequentially to fill the gap, but **skip numbers already taken by completed tickets**.

After deleting T-003:
- T-004-search.md: next available number after T-002 is T-003 → rename to T-003-search.md
- T-006-notifications.md: next available number after T-003 is T-004 (T-005 is taken by completed) → rename to T-004... wait, T-005 is completed and between them.

Actually, the simplest correct approach: **only decrement pending tickets that had a higher number than the deleted ticket, by 1, but skip if that number is taken by a completed ticket.**

This gets complicated. Simpler rule:

### Revised strategy — compact pending tickets only

After removing the deleted entry from queue.txt:
1. Collect all completed ticket numbers into a set (these are immovable)
2. Collect all pending tickets in queue order
3. Assign pending tickets the lowest available numbers starting from 1, skipping any number in the completed set
4. Rename files on disk and update queue.txt accordingly

After deleting T-003 from the example above:
```
✅ T-001-setup.md          ← completed, frozen
✅ T-002-auth.md           ← completed, frozen
T-003-search.md            ← was T-004, assigned first available number (3)
✅ T-005-deploy.md         ← completed, frozen
T-006-notifications.md     ← was T-006, next available after 3 is 4, but wait — should this become T-004?
```

Hmm, the issue is completed tickets can be interspersed. Let me simplify further:

### Final strategy — just decrement by 1

After removing the deleted ticket:
1. For each **pending** ticket in queue.txt that appears **after** the deleted entry and has a **higher ticket number**:
   - Decrement its number by 1
   - **Unless** that number is already taken (by a completed or other ticket) — in that case, skip renumbering this ticket and all subsequent ones
2. Rename files on disk, update queue.txt

This handles the common case (pending tickets at the end of the queue) and bails out gracefully if there are completed tickets interspersed.

For the example:
- Delete T-003. Pending tickets after it with higher numbers: T-004, T-006
- T-004 → T-003 (not taken) ✓
- T-006 → T-005 (taken by completed!) → stop renumbering
- Result: T-003-search.md, T-006-notifications.md stays

This is safe and predictable.

## Files to modify
- `packages/api/src/routes/server.ts` — the DELETE endpoint (~line 226)

## Notes
- Use `fs.rename` for the file rename (atomic on same filesystem)
- The response should return the updated queue so the UI can refresh
