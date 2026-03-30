# T-025: Fix project directory field mismatch

## Problem
The DB stores `workingDirectory` but the shared schema and API use `directory`. This causes the directory field to appear empty in the project settings UI — the data is there, but under the wrong key.

## Current state
- `packages/shared/src/schemas/project.ts`: `ProjectSchema`, `CreateProjectSchema`, `UpdateProjectSchema` all use `directory`
- `packages/api/src/routes/projects.ts` POST handler writes `directory` (line 20)
- Doc read/write endpoints already have a fallback: `project.workingDirectory ?? project.directory` (lines 74, 103)
- All 5 projects in the DB (`dialocus_v2.projects`) have `workingDirectory` set correctly

## Fix
Rename `workingDirectory` to `directory` in MongoDB so the field matches the schema everywhere.

### 1. Migrate the DB field
Run via `mongosh` against `dialocus_v2`:
```js
db.projects.updateMany(
  { workingDirectory: { $exists: true } },
  [{ $set: { directory: "$workingDirectory" } }, { $unset: "workingDirectory" }]
)
```

### 2. Remove the fallback in projects.ts
In `packages/api/src/routes/projects.ts`, replace both occurrences of:
```ts
const dir = (project.workingDirectory ?? project.directory) as string
```
with:
```ts
const dir = project.directory as string
```

## Verification
- Open the UI, go to any project's settings — the directory field should show the correct path
- Doc read/write endpoints should still work (test by viewing PRODUCT.md or ENGINEERING.md for a project)
