# Handoff Notes

*Agent handoff context — most recent entries at top.*

## T-002: Slim Context Docs — Stop Inlining, Start Pointing
**Date:** 2026-03-29
**Built:** Made CLAUDE.md a slim pointer file (~10 lines). PRODUCT.md and ENGINEERING.md are now slim overviews; full detail moved to PRODUCT_ZOOMED.md and ENGINEERING_ZOOMED.md. Sync writes the template directly (no placeholder replacement). The docs editor in project settings now has 4 tabs: Product, Product (detailed), Engineering, Engineering (detailed).
**Files changed:**
- `CLAUDE.md` — slim pointer file
- `PRODUCT.md` / `ENGINEERING.md` — slim overviews
- `PRODUCT_ZOOMED.md` / `ENGINEERING_ZOOMED.md` — full detail (new)
- `packages/api/src/routes/sync.ts` — removed placeholder replacement
- `packages/api/src/routes/projects.ts` — expanded docType enum to 4 values
- `packages/app/src/api.ts` — expanded docType union type
- `packages/app/src/components/project-settings.tsx` — 4 doc tabs with queries/state for zoomed docs
**Patterns/decisions:** DocType enum expanded inline in route handlers (not extracted to shared schema) since it's only used in two endpoints. Zoomed files save alongside slim files in one "Save Docs" action.
**Gotchas:** The `claudeMdTemplate` stored in the DB may still contain old placeholder syntax (e.g. `{{product.md}}`). It needs to be updated via the UI to the new pointer-only format — sync no longer does placeholder replacement.
---
