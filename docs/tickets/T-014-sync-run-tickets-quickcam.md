# T-014: Sync run-tickets.sh to quickcam

## Goal
Replace `/Users/neal/workspace/quickcam/scripts/run-tickets.sh` with the canonical version from dialocus so all repos use identical ticket infrastructure.

## What to do

1. Read `/Users/neal/workspace/dialocus/scripts/run-tickets.sh` (the source of truth)
2. Overwrite `/Users/neal/workspace/quickcam/scripts/run-tickets.sh` with that exact content
3. Ensure the file is executable (`chmod +x`)
4. Verify `docs/tickets/queue.txt` exists and has the standard header

## Important
- Copy the file **verbatim** — do not modify, improve, or adapt it
- This is a cross-repo operation: you are working in the dialocus repo but writing to the quickcam repo path
