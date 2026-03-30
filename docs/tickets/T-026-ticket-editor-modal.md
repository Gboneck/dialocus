# T-026: Ticket editor modal

## Goal
Clicking a ticket row in the queue opens a modal where you can read, edit, and save the ticket markdown — or delete the ticket entirely.

## Backend

### Read ticket: `GET /api/projects/:id/tickets/:filename`

Add to `packages/api/src/routes/server.ts`.

Read `docs/tickets/{filename}` from the project directory. Return `{ content: string }`. 404 if not found.

### Save ticket: `PUT /api/projects/:id/tickets/:filename`

**Request body:**
```json
{ "content": "...", "filename": "new-filename.md" }
```

1. Write `content` to `docs/tickets/{filename}` in the project directory
2. If `filename` in the body differs from the URL param (rename):
   - Write content to the new filename instead
   - Delete the old file
   - Update `queue.txt` — replace the old filename with the new one (preserve ✅ prefix if present)
3. Return `{ ok: true }`

### Delete ticket: `DELETE /api/projects/:id/tickets/:filename`

1. Delete `docs/tickets/{filename}` from the project directory
2. Remove the line containing that filename from `queue.txt`
3. Return `{ ok: true }`

## Frontend API client

Add to `packages/app/src/api.ts` in `projectsApi`:

```ts
ticketContent: (id: string, filename: string) =>
  fetchJSON<{ content: string }>(`${BASE}/projects/${id}/tickets/${encodeURIComponent(filename)}`),

ticketSave: (id: string, filename: string, body: { content: string; filename: string }) =>
  fetchJSON<{ ok: boolean }>(`${BASE}/projects/${id}/tickets/${encodeURIComponent(filename)}`, {
    method: 'PUT',
    body: JSON.stringify(body),
  }),

ticketDelete: (id: string, filename: string) =>
  fetchJSON<{ ok: boolean }>(`${BASE}/projects/${id}/tickets/${encodeURIComponent(filename)}`, {
    method: 'DELETE',
  }),
```

## Frontend

### Make ticket rows clickable

In `project-settings.tsx`, each ticket row in the table becomes clickable. Clicking anywhere on the row sets state to open the editor modal for that ticket. Use `cursor-pointer` and a hover highlight on rows.

### Editor modal

Open when a ticket is selected. Fetch content via `ticketContent`. Structure:

```
┌─────────────────────────────────────────────┐
│  Filename: [T-026-ticket-editor-modal.md  ] │
│─────────────────────────────────────────────│
│                                             │
│  (MarkdownEditor — full ticket content)     │
│                                             │
│─────────────────────────────────────────────│
│  [Delete]                    [Cancel] [Save]│
└─────────────────────────────────────────────┘
```

- **Filename field** — editable text input at the top showing the current filename. Renaming here triggers a rename on save.
- **Editor area** — reuse the existing `MarkdownEditor` component (CodeMirror-based). Fill the modal body.
- **Footer buttons:**
  - **Delete** — left-aligned, red/danger style. Confirm with `window.confirm("Delete {filename}?")` before calling `ticketDelete`. On success, close modal and invalidate the ticket queue query.
  - **Cancel** — close modal, discard changes.
  - **Save** — call `ticketSave` with the current content and filename. On success, close modal and invalidate the ticket queue query. Disable while mutation is pending.

### Modal sizing and style

Follow the same modal pattern already used for ticket progress (fixed overlay, backdrop click to close, dark theme). Size: `w-[800px] max-h-[85vh]` — wider than the progress modal since you're editing.

### Loading state

Show a simple "Loading..." text in the editor area while the ticket content is being fetched. Don't mount the editor until content arrives.
