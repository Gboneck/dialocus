# T-042: Sync TEST_SETUP_INSTRUCTIONS.md to project directories

## Goal

When a project is synced, write a `TEST_SETUP_INSTRUCTIONS.md` file to its directory explaining what the project's own `TEST_SETUP.md` should contain. This gives every project clear instructions for creating the file that the QA runner (T-041) reads.

Follows the same pattern as `frontendMd` → `FRONTEND.md` and `backendMd` → `STANDARDS.md`.

## Work

### 1. Update `GlobalConfigSchema` in `packages/shared/src/schemas/global-config.ts`

Add to `GlobalConfigSchema`:
```typescript
testSetupInstructionsMd: z.string().default(''),
```

Add to `UpdateGlobalConfigSchema`:
```typescript
testSetupInstructionsMd: z.string().optional(),
```

### 2. Update `syncProject` in `packages/api/src/routes/sync.ts`

After the existing `backendMd` write block, add:
```typescript
if (config.testSetupInstructionsMd) {
  await writeFile(join(dir, 'TEST_SETUP_INSTRUCTIONS.md'), config.testSetupInstructionsMd, 'utf-8')
}
```

### 3. Seed a default value for `testSetupInstructionsMd`

Find where global config is initialized or seeded (likely in the global-config route's `getConfig` or an init script). Set the default content of `testSetupInstructionsMd` to the following:

```markdown
# TEST_SETUP.md Instructions

This file is written by Dialocus and explains how to create `TEST_SETUP.md` for this project.

---

Create a file named `TEST_SETUP.md` at the root of this repository. It will be read by the
QA agent that verifies browser flows after each ticket is implemented.

## What to include

**How to start the app** — the command to run the dev server and which ports it uses.

**How to open the app** — the URL the QA agent should navigate to (e.g. `http://localhost:3000`).

**Authentication** — if the app requires login, provide test credentials or describe how to
create a test account. If the app is unauthenticated, say so.

**Key navigation** — brief description of where things live in the UI so the agent can orient
itself (e.g. "projects are listed on the left sidebar", "click + to create a new item").

**QA notes** — anything the agent needs to know to test effectively:
- Data persistence behavior (does test data persist between sessions?)
- Async operations that take time (e.g. background jobs, streaming responses)
- Known flaky areas or things to avoid

## Format

Plain prose. No machine-parseable fields required. Write it as if briefing a new human tester
who has never seen the app.

## Example

```
# TEST_SETUP.md

Start the app with `pnpm dev`. Frontend runs on :3000, API on :3001.

No login required — users land directly on the dashboard.

The left sidebar lists all projects. Click a project to open it. Use the + button
in the top right to create new items.

Data persists in MongoDB between test runs. Background sync jobs may take 2-3 seconds
to complete after an action — wait before asserting their result.
```
```

If the global config is stored as a MongoDB document and initialized lazily (i.e. created on first read if missing), set this as the default in the Zod schema using `.default(...)` with the above content so it populates automatically without a migration.

### 4. Add `StandardsSection` entry in `packages/app/src/components/global-settings.tsx`

In `GlobalSettings`, add a new `<StandardsSection>` below the existing `STANDARDS.md` entry:

```tsx
<StandardsSection
  title="TEST_SETUP_INSTRUCTIONS.md"
  field="testSetupInstructionsMd"
  placeholder="Instructions for creating TEST_SETUP.md in each project..."
/>
```

The `StandardsSection` component takes `field: 'frontendMd' | 'backendMd'` — widen this union to also include `'testSetupInstructionsMd'`. The component's data access (`data[field]`) and save mutation (`configApi.update({ [field]: draft })`) already handle dynamic fields generically, so no other changes to the component are needed.

---

## QA Flows

> This section is for the QA runner agent, not for you to implement. Do not write test files or test infrastructure based on this section.

- User opens Global Settings and sees a "TEST_SETUP_INSTRUCTIONS.md" section with a textarea pre-populated with the default instructions content
- User edits the textarea, clicks Save, and sees a "Saved" confirmation
- User clicks "Sync All" and sees a success message listing synced projects

---

## Doc Changes

**ENGINEERING.md** — update the Sync subsystem description to mention `TEST_SETUP_INSTRUCTIONS.md` is synced alongside CLAUDE.md and standards files.

**ENGINEERING_ZOOMED.md** — no change needed (sync internals are already documented; this follows the same pattern).

**PRODUCT.md** — no change needed.

**PRODUCT_ZOOMED.md** — no change needed.

## Changes

- `packages/shared/src/schemas/global-config.ts` — added `testSetupInstructionsMd: z.string().default('')` to `GlobalConfigSchema` and `.optional()` to `UpdateGlobalConfigSchema`
- `packages/api/src/routes/sync.ts` — added `testSetupInstructionsMd` write block after `backendMd`
- `packages/api/src/routes/global-config.ts` — added `testSetupInstructionsMd: ''` to the lazy-init fallback object in `getConfig`
- `packages/app/src/components/global-settings.tsx` — widened `StandardsSection` `field` union to include `'testSetupInstructionsMd'`; added `<StandardsSection>` entry for TEST_SETUP_INSTRUCTIONS.md below STANDARDS.md
- `ENGINEERING.md` — updated Sync subsystem description to mention TEST_SETUP_INSTRUCTIONS.md
