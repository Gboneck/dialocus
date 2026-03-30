# T-016: Sync run-tickets.sh to studio (divyer)

## Goal
Set up ticket infrastructure in `/Users/neal/workspace/studio/` to match the standard used in dialocus and all other repos.

## What to do

### 1. Create scripts/run-tickets.sh
- Create the directory `/Users/neal/workspace/studio/scripts/`
- Read `/Users/neal/workspace/dialocus/scripts/run-tickets.sh` (the source of truth)
- Write that exact content to `/Users/neal/workspace/studio/scripts/run-tickets.sh`
- Ensure the file is executable (`chmod +x`)

### 2. Rename existing tickets to T-NNN convention
Rename these files in `/Users/neal/workspace/studio/docs/tickets/`:

| Current filename | New filename |
|---|---|
| `fix-sidebar-dual-active-tab.md` | `T-001-fix-sidebar-dual-active-tab.md` |
| `temp-add-client-error-detail.md` | `T-002-temp-add-client-error-detail.md` |
| `sentry-error-tracking.md` | `T-003-sentry-error-tracking.md` |
| `remove-in-session-asset-submission.md` | `T-004-remove-in-session-asset-submission.md` |

Use `git mv` for each rename so history is preserved.

### 3. Reformat queue.txt
Replace the contents of `/Users/neal/workspace/studio/docs/tickets/queue.txt` with:
```
# Ticket queue — add ticket filenames below, one per line
# Prefix with ✅ when complete
T-001-fix-sidebar-dual-active-tab.md
T-002-temp-add-client-error-detail.md
T-003-sentry-error-tracking.md
T-004-remove-in-session-asset-submission.md
```

## Important
- Copy `run-tickets.sh` **verbatim** — do not modify, improve, or adapt it
- This is a cross-repo operation: you are working in the dialocus repo but writing to the studio repo path
- The ticket renames preserve the original ordering from queue.txt
