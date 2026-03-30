# T-002: Slim Context Docs — Stop Inlining, Start Pointing

## Problem
CLAUDE.md currently inlines the full content of PRODUCT.md and ENGINEERING.md via template placeholders. This means every Claude session loads ~270 lines of context docs upfront, slowing down agent start time. Ironically, the sync system also appends a "read these files as needed" section — contradicting the inlining.

## Solution
Make CLAUDE.md a slim pointer file. Sync just writes the template as-is — no placeholder replacement for docs. Detailed docs live on disk for Claude to read on demand.

## Changes

### 1. Split the docs (per project on disk)

**PRODUCT.md** — Replace with slim overview (~20-30 lines). Core insight, modes, what's built vs not. One-liner descriptions, not full explanations.

**PRODUCT_ZOOMED.md** — Current PRODUCT.md content moved here verbatim.

**ENGINEERING.md** — Replace with slim overview (~30-40 lines). Architecture summary, key subsystems as one-liners, how to run, data model at a glance.

**ENGINEERING_ZOOMED.md** — Current ENGINEERING.md content moved here verbatim.

### 2. Simplify sync (`packages/api/src/routes/sync.ts`)

- Remove `assembleClaudeMd()` function and all placeholder replacement logic
- Remove `readFileOrEmpty` calls for PRODUCT.md / ENGINEERING.md
- Remove the hardcoded `CONTEXT_FILES_SECTION` constant
- Sync becomes: write `config.claudeMdTemplate` directly to `<projectDir>/CLAUDE.md`
- Keep the global standards file writing (frontend.md, backend.md) as-is

### 3. Update the template in DB

The `claudeMdTemplate` stored in global config should be updated to something like:

```
## Context Files
Read these AS NEEDED — do not load all upfront.
- PRODUCT.md — product overview (slim). Read PRODUCT_ZOOMED.md for deep detail.
- ENGINEERING.md — architecture overview (slim). Read ENGINEERING_ZOOMED.md for deep detail.
- docs/standards/*.md — shared coding standards

Read the relevant file when you need that context, not before.
```

This is the entire CLAUDE.md content. Short, just pointers.

### 4. Update shared schema if needed

If `GlobalConfig` schema or the template UI references placeholder syntax in help text or validation, update accordingly. Placeholders like `{{product.md}}` are no longer supported.

### 5. Make zoomed files editable in the UI

The docs editor currently supports two doc types (`product`, `engineering`). Extend to four:

**API (`packages/api/src/routes/projects.ts`):**
- Expand the Zod enum from `['product', 'engineering']` to `['product', 'engineering', 'product-zoomed', 'engineering-zoomed']`
- Map `product-zoomed` → `PRODUCT_ZOOMED.md`, `engineering-zoomed` → `ENGINEERING_ZOOMED.md`

**API client (`packages/app/src/api.ts`):**
- Update the `docType` union type to include `'product-zoomed' | 'engineering-zoomed'`

**Frontend (`packages/app/src/components/project-settings.tsx`):**
- The context tab currently has two buttons switching between product and engineering editors
- Add four tabs/buttons: `Product` | `Product (detailed)` | `Engineering` | `Engineering (detailed)`
- Each tab loads/saves its corresponding doc type
- All four share the same CodeMirror editor pattern already in use

## Out of Scope
- Changing frontendMd / backendMd handling

## Verification
- After sync, CLAUDE.md should be <20 lines (just pointers)
- PRODUCT.md and ENGINEERING.md should be slim overviews
- PRODUCT_ZOOMED.md and ENGINEERING_ZOOMED.md should contain the original detailed content
- A new Claude session should be able to read the overview, then drill into zoomed files when it needs detail
