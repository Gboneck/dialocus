# T-038: File Attachments in Chat

## Goal

Let users attach images and PDFs to chat messages. Files are saved to the project's working directory so Claude can read them natively with its `Read` tool (which supports both image and PDF types). Files are scoped to a thread and deleted when the thread is deleted.

## Work

### Storage convention

Uploaded files are stored at `{project.workingDirectory}/.dialocus/uploads/{threadId}/{uuid}-{originalFilename}`.

This path is inside the project directory, so Claude's `Read` tool can access them without any path manipulation.

Allowed MIME types: `image/png`, `image/jpeg`, `image/gif`, `image/webp`, `application/pdf`.

### Backend

**1. Install `@fastify/multipart`** in `packages/api`.

**2. Upload endpoint** — `POST /api/threads/:id/upload`

- Accepts multipart form data with a single `file` field
- Validates MIME type against the allowed list; reject others with 400
- Ensures `.dialocus/uploads/{threadId}/` exists in the project `cwd`, creates it if not
- Saves file as `{uuid}-{originalFilename}`
- Returns `{ path: string, filename: string }` where `path` is the full absolute path on disk

The endpoint must fetch the thread to resolve `cwd` (same pattern as the chat route: look up thread → look up project → get `workingDirectory ?? directory`).

**3. Extend shared schemas** in `packages/shared/src/schemas/thread.ts`:

```typescript
export const AttachmentSchema = z.object({
  path: z.string(),    // absolute path on disk
  filename: z.string(), // original display name
})
export type Attachment = z.infer<typeof AttachmentSchema>

// Update SendMessageSchema
export const SendMessageSchema = z.object({
  content: z.string().min(1),
  attachments: z.array(AttachmentSchema).optional(),
})

// Update Message type
export const MessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  attachments: z.array(AttachmentSchema).optional(),
  timestamp: z.string().datetime(),
})
```

**4. Extend `runClaude`** in `claude-runner.ts`:

Add an optional `attachments` param to `RunClaudeOptions` and `buildClaudeArgs`. When attachments are present, append to the user prompt before the dev flow reminder:

```
The user has attached the following file(s). Use the Read tool to read them before responding:
- filename.pdf (path: /absolute/path/filename.pdf)
- screenshot.png (path: /absolute/path/screenshot.png)
```

Inject this block between the main message content and the `DEV_FLOW_REMINDER`.

**5. Update chat route** in `routes/chat.ts`:

- Parse attachments from `input.attachments` and pass through to `runClaude`
- Store attachments on the user message in MongoDB alongside `role`, `content`, `timestamp`

**6. Thread delete cleanup** in `routes/threads.ts`:

After `deleteOne`, also delete the uploads directory for the thread:
```typescript
import { rm } from 'fs/promises'
// after delete:
const uploadsDir = path.join(cwd, '.dialocus', 'uploads', id)
await rm(uploadsDir, { recursive: true, force: true })
```

The route already has access to `thread` (fetch it before deleting, same as compress does). Resolve `cwd` from the project the same way the chat route does. If the directory doesn't exist, `force: true` makes `rm` a no-op.

### Frontend

**7. API layer** — extend `packages/app/src/api.ts`:

```typescript
// Upload a file and return its server path
upload: async (threadId: string, file: File): Promise<{ path: string; filename: string }>

// Extend send to accept attachments
send: async (threadId: string, { content, attachments }: { content: string; attachments?: Attachment[] })
```

**8. Update `Composer`** — `packages/app/src/components/composer.tsx`:

Composer manages pending attachments as local state (array of `{ path, filename }` — populated after upload completes). This is draft state, appropriate for local state per FRONTEND.md.

Props additions:
```typescript
threadId: string
onSend: (content: string, attachments: Attachment[]) => void
```

Three input methods:
- **Paperclip button** — opens `<input type="file" accept="image/*,.pdf" multiple>`, triggers upload for each file
- **Drag-and-drop** — `onDragOver` / `onDrop` on the outer container; filter for allowed types, upload dropped files
- **Clipboard paste** — `onPaste` on the textarea; check `e.clipboardData.files` for image files, upload them

Upload flow: on file receipt (from any of the three paths), call `chatApi.upload(threadId, file)`. On success, add `{ path, filename }` to pending attachments state. Show a spinner or loading state on the individual attachment chip while uploading.

Pending attachments display: render chips above the textarea showing filename + an ✕ remove button. Use a small chip style (e.g., `text-xs bg-gray-600 rounded px-2 py-1`). Show a Loader2 spinner in the chip while upload is in-flight.

On send: pass `pendingAttachments` to `onSend`, then clear them.

Disable send while any attachment is still uploading.

**9. Update `MessagePanel`** — `packages/app/src/components/message-panel.tsx`:

The existing `handleSend` calls `chatApi.send(threadId, { content })`. Update it to `chatApi.send(threadId, { content, attachments })` and store attachments on the optimistic user message for display.

Pass `threadId` down to `Composer`.

**10. Update `MessageFeed`** — `packages/app/src/components/message-feed.tsx`:

For user messages that have `attachments`, render them below the message text:
```
📎 filename.pdf
📎 screenshot.png
```

Simple text display — just the filename. No link needed.

### Tests

- API: upload endpoint happy path (file saved, path returned), reject invalid MIME type, 404 on unknown thread
- API: send message with attachments — verify prompt injected correctly (unit test on `buildClaudeArgs` or integration)
- API: thread delete cleans up uploads dir

---

## Doc Changes

**ENGINEERING.md** — add file attachment flow to the chat architecture section.

**ENGINEERING_ZOOMED.md** — document upload storage path convention, allowed MIME types, prompt injection format, and thread delete cleanup behavior.

**PRODUCT.md** — note file attachment support (images + PDFs).

## Changes

- `packages/shared/src/schemas/thread.ts` — added `AttachmentSchema` + `Attachment` type; added optional `attachments` field to `MessageSchema` and `SendMessageSchema`
- `packages/api/package.json` — added `@fastify/multipart` dependency
- `packages/api/src/index.ts` — registered `@fastify/multipart` plugin
- `packages/api/src/routes/threads.ts` — added `POST /api/threads/:id/upload` endpoint; updated `DELETE /api/threads/:id` to fetch thread+project before delete and clean up uploads dir
- `packages/api/src/claude-runner.ts` — added `attachments` to `RunClaudeOptions` + `buildClaudeArgs`; injects file list into prompt between message content and `DEV_FLOW_REMINDER`
- `packages/api/src/routes/chat.ts` — parses `input.attachments`, stores on user message, passes to `runClaude`
- `packages/app/src/api.ts` — added `chatApi.upload`; updated `chatApi.send` type to accept `attachments`
- `packages/app/src/hooks/useThreadChat.ts` — updated `sendMessage` signature to accept optional `attachments`
- `packages/app/src/components/composer.tsx` — added paperclip button, drag-and-drop, clipboard paste, pending attachment chips with upload spinner, `threadId` prop
- `packages/app/src/components/message-panel.tsx` — updated `handleSend` to accept + forward attachments; added `threadId` prop to both `Composer` instances; imported `Attachment` type
- `packages/app/src/components/message-feed.tsx` — renders attachment list below user message content
- `ENGINEERING.md` — added File Attachments to Key Subsystems
- `ENGINEERING_ZOOMED.md` — added File Attachments section documenting storage path, MIME types, prompt injection, delete cleanup, and frontend upload flow
- `PRODUCT.md` — added file attachments to What's Built; removed attachments from What's Not Built
