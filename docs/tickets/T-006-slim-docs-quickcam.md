# T-006: Slim Docs — QuickCam

## Task
Split PRODUCT.md and ENGINEERING.md into slim overviews + detailed zoomed files for the QuickCam project.

**Project directory:** `/Users/neal/workspace/quickcam`

## Steps

All file operations use absolute paths under `/Users/neal/workspace/quickcam`.

1. Copy `/Users/neal/workspace/quickcam/PRODUCT.md` → `/Users/neal/workspace/quickcam/PRODUCT_ZOOMED.md` (verbatim, preserve all content)
2. Copy `/Users/neal/workspace/quickcam/ENGINEERING.md` → `/Users/neal/workspace/quickcam/ENGINEERING_ZOOMED.md` (verbatim, preserve all content)
3. Read and understand the current content of each file
4. Rewrite `/Users/neal/workspace/quickcam/PRODUCT.md` as a slim overview (~20-30 lines): core purpose, key concepts as one-liners, what's built vs not built
5. Rewrite `/Users/neal/workspace/quickcam/ENGINEERING.md` as a slim overview (~30-40 lines): architecture at a glance, key subsystems as one-liners, how to run, data model summary

## Guidelines
- The slim versions must be genuinely useful summaries — an agent should understand what the project is and how it works at a high level without needing the zoomed file
- Do NOT write "see zoomed file for details" stubs — write real content
- Keep section headers for scannability
- Preserve any critical invariants or gotchas in the slim version (one-liner each)
