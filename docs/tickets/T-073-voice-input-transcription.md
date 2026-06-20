# T-073: Voice input — push-to-talk transcription into the composer

## Goal

Let the user dictate a message instead of typing it. A microphone button in the
composer records audio, sends it to OpenAI's transcription API, and appends the
returned text into the message textarea for review/edit before sending.

This is the app's **first direct third-party AI API call** — every other AI
interaction spawns the `claude` CLI. The transcription call is stateless and
isolated behind one route; it does not change the chat/CLI architecture.

## Decisions (already made — do not re-litigate)

- **Backend:** OpenAI transcription API (`POST https://api.openai.com/v1/audio/transcriptions`),
  model **`gpt-4o-mini-transcribe`** (OpenAI's recommended default — better than
  `whisper-1`, half the price of full `gpt-4o-transcribe`, plenty for dictation).
  Use the global `fetch` + global `FormData`/`Blob` to forward the audio — **do NOT
  add the `openai` npm package or any new dependency.** Put the model id in a single
  named constant so it can be swapped to `gpt-4o-transcribe` (higher accuracy) later.
- **API key:** read `process.env.OPENAI_API_KEY` at request time. When unset, the
  feature is **locked** — the route returns `400 { error: 'Transcription not configured — set OPENAI_API_KEY' }`,
  mirroring how the Secrets feature behaves when `DIALOCUS_SECRETS_KEY` is unset.
  The rest of the app is unaffected.
- **Stop method:** manual. Tap the mic to start recording; tap again to stop and
  transcribe. No silence/VAD auto-stop (can be a later enhancement).
- **Insert behavior:** the transcript is **appended** to whatever is already in the
  textarea (with a single space separator if the existing text is non-empty), and
  the textarea keeps focus. **Never auto-send** — the user presses Enter as usual.
- **Audio is not persisted.** It streams browser → API route → OpenAI and is never
  written to disk or MongoDB. No threadId is involved — transcription is stateless.

## Work

### Backend — new transcription route

Create `packages/api/src/routes/transcribe.ts` exporting
`registerTranscribeRoutes({ app })`, registered in `packages/api/src/index.ts`
alongside the other `register*Routes` calls.

- `POST /api/transcribe` — multipart, single audio file field named `audio`.
  - Use the existing `@fastify/multipart` `req.file()` pattern (see
    `routes/threads.ts:78` upload handler).
  - If `process.env.OPENAI_API_KEY` is unset → `400` with the locked-error message
    above (check this **before** reading the file).
  - If no file → `400 { error: 'No audio provided' }`.
  - Read the uploaded audio into a Buffer. Reject audio larger than the OpenAI
    limit (**25 MB**) with a `400` and a clear message (constant
    `MAX_AUDIO_BYTES = 25 * 1024 * 1024`).
  - Build a global `FormData` with the audio as a `Blob` (use the upload's
    `mimetype` for the blob type and a filename derived from it, e.g.
    `audio.webm`), plus `model` = the transcription-model constant. `fetch` it to
    OpenAI with `Authorization: Bearer ${key}`.
  - On a non-2xx response from OpenAI, log the status + body server-side (do not
    leak it raw to the client) and return `502 { error: 'Transcription failed' }`.
  - On success, return `{ text }` (OpenAI returns `{ text }` for the default
    `json` response format).
- Keep the file under ~120 lines, one concern. Add a `CLAUDE.md` only if you judge
  it warranted by the surrounding convention (the other single-route files don't
  each have one — match what `routes/` already does).

### Frontend — recorder hook + mic button

**Recorder logic in a hook** (`packages/app/src/hooks/use-voice-recorder.ts` —
create `hooks/` if it doesn't exist), per FRONTEND.md "put logic in hooks,
components stay thin." The hook owns the imperative media lifecycle:

- Exposes: `{ status, start, stop, error }` where `status` is one of
  `'idle' | 'recording' | 'transcribing'`.
- `start()`: `navigator.mediaDevices.getUserMedia({ audio: true })`, then a
  `MediaRecorder` collecting chunks. Use the recorder's actual `mimeType` when
  building the upload blob (Chrome → `audio/webm`, Safari → `audio/mp4`; OpenAI
  accepts both).
- `stop()`: stop the recorder + release the `MediaStream` tracks (so the OS mic
  indicator turns off), assemble the blob, set `status = 'transcribing'`, POST to
  `/api/transcribe`, and resolve with the transcript text (return it / hand it to
  a callback so the composer can append it).
- **Refs are required** for the `MediaRecorder`, the `MediaStream`, and the chunk
  buffer — these are imperative browser objects that must not trigger re-renders.
  Per FRONTEND.md, add a brief comment on each ref explaining why it's a ref.
  Ephemeral recording flags (`status`, `error`) live as the hook's local state,
  consistent with how `composer.tsx` already holds ephemeral composer state
  (`text`, `pendingAttachments`) locally — this is interaction-scoped state, not
  shared server/global state, so it does not belong in Zustand or React Query.
- `error` captures: permission denied, no secure context / unsupported browser,
  and a failed/locked transcription request — each as a short human-readable
  string.

**API client:** add `chatApi.transcribe(blob, mimeType): Promise<string>` to
`packages/app/src/api.ts`, following the existing `chatApi.upload` FormData
pattern (`api.ts:248`) — build a `FormData`, append the blob as `audio`, POST to
`${BASE}/transcribe`, throw on non-ok with the server's `error` message.

**Mic button in the composer** (`packages/app/src/components/composer.tsx`): add a
button to the existing right-hand button column (the `flex flex-col` stack with
the stop/attach/compress buttons), matching their exact sizing classes
(`w-11 h-11 md:w-8 md:h-8`) and the lucide-icon + `title` convention already used
there. Use lucide `Mic` (idle), a stop/recording affordance when recording (e.g.
lucide `Square` with a red tint + subtle pulse so it's unmistakably "recording,
tap to stop"), and `Loader2` (spinning) while transcribing.

- Clicking toggles `start`/`stop` based on `status`.
- On transcript resolved, append it to the composer's `text` state (space-join if
  non-empty) and refocus the textarea.
- The button is **allowed while a response is streaming** (unlike the attach
  button, which is disabled): dictating only populates the textarea, it does not
  upload to the thread or send. It is disabled only while `status === 'transcribing'`.
- **Feedback (FRONTEND.md: every action must have feedback):** the button's
  three visual states cover start/stop/working. Surface `error` as a small inline
  message near the composer (e.g. low-key red text above the textarea row) that
  clears on the next successful action — do not swallow it silently. There is no
  toast system in this app; inline is the established pattern.

### Secure-context constraint (document, don't try to solve)

`getUserMedia` only works in a secure context — fine on `localhost`, but **not**
over a plain-HTTP Tailscale IP, where it will be `undefined`/throw. The hook must
detect this (`navigator.mediaDevices` missing) and set a clear `error` ("Microphone
needs HTTPS or localhost") rather than crash. Note this limitation in the docs
(see Doc Changes). Do not attempt to set up HTTPS/Tailscale Serve in this ticket.

## Out of scope / future enhancement

This ticket is **batch** transcription (record → stop → send whole clip → get text).
Do **not** build streaming. For reference only: OpenAI shipped `GPT-Realtime-Whisper`
(May 2026), a websocket streaming model that transcribes word-by-word as you speak.
That would be the upgrade path if we ever want live-as-you-speak dictation — it needs
a streaming pipeline well beyond this ticket and buys nothing when the user reviews
the text before sending. Leave a single `// REVISIT:` note near the model constant
pointing at this as the streaming upgrade path; build nothing for it now.

## Testing

- **Backend route test** (real Fastify instance, mirror existing route tests):
  - key unset → `400` locked error (assert it short-circuits before file handling)
  - no file → `400`
  - happy path → mock global `fetch` to return `{ text: '...' }`, assert the route
    returns `{ text }` and that the outbound request carried the model + auth header
  - OpenAI non-2xx → `502`, and the raw OpenAI body is not in the client response
- **Frontend hook test** (`use-voice-recorder`): jsdom has no `MediaRecorder`/
  `getUserMedia` — stub them. Cover: missing `navigator.mediaDevices` → `error`
  set, status stays `idle`; a start→stop cycle drives `idle → recording →
  transcribing → idle` and calls `chatApi.transcribe`. Don't unit-test the button
  layout (per STANDARDS testing rules) — the browser flow is covered by QA below.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about
each of the following files. Then fill in the `## Changes` section before closing.

**PRODUCT.md** — Add voice input to "What's Built": a mic button in the composer
dictates a message via OpenAI transcription, appended to the textarea for review
(not auto-sent). Note it needs `OPENAI_API_KEY` and a secure context (localhost/HTTPS).
Remove it from any "What's Not Built" framing if implied.

**PRODUCT_ZOOMED.md** — Record the behavior contract: manual start/stop, append-not-
replace, never auto-send, audio never persisted, self-locks without the key, and
the secure-context (Tailscale plain-HTTP) limitation.

**ENGINEERING.md** — Add a **Voice Input / Transcription** subsystem bullet: stateless
`POST /api/transcribe` forwards browser-recorded audio to OpenAI `gpt-4o-transcribe`
via raw `fetch` (no SDK/dependency), key from `OPENAI_API_KEY` (locks when unset),
frontend logic in `use-voice-recorder` hook + mic button in the composer. Call out
that this is the first direct third-party AI API call (everything else spawns the CLI).

**ENGINEERING_ZOOMED.md** — Internals worth knowing: the multipart→`FormData`/`Blob`
forwarding trick on Node 22 globals, the 25 MB cap, the model constant location, the
refs-for-media-objects decision in the hook, and the secure-context detection.

If a file needs no change, say why.

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement. -->

- With `OPENAI_API_KEY` set and the app on `localhost`, the composer shows a
  microphone button alongside the attach/compress buttons.
- Clicking the mic button prompts for (or uses granted) microphone permission and
  the button visibly switches to a "recording" state.
- Clicking it again switches to a spinner ("transcribing"), then transcribed text
  appears appended in the message textarea and the button returns to idle. The
  message is NOT auto-sent — the user can still edit and must press Enter/Send.
- If existing text is already in the textarea, the transcript is appended after it
  (not replacing it).
- When microphone permission is denied (or the browser has no mic), a clear inline
  error message appears near the composer instead of a silent failure or crash.
- The mic button is usable while a Claude response is streaming (it only fills the
  textarea).

## Changes

**Backend:** New `packages/api/src/routes/transcribe.ts` — stateless `POST /api/transcribe`
that forwards a multipart audio clip to OpenAI `gpt-4o-mini-transcribe` via the Node 22
global `fetch`/`FormData`/`Blob` (no SDK, no new dependency) and returns `{ text }`.
`OPENAI_API_KEY` is read at request time and checked before `req.file()` (locks with a 400
when unset, mirroring the Secrets lock); `MAX_AUDIO_BYTES = 25 MB` cap; a non-2xx from
OpenAI is logged server-side and returned as a generic `502` (raw body never leaks). The
model is a single named constant with a `// REVISIT:` note pointing at the streaming
upgrade path. Registered in `index.ts`. Tested in `transcribe.test.ts` (real Fastify +
multipart, fetch mocked): locked-without-key (short-circuits before file handling),
no-file, happy path (asserts model + auth header forwarded), and OpenAI non-2xx → 502
with the raw body absent. All 58 api tests pass.

**Frontend:** New `packages/app/src/hooks/use-voice-recorder.ts` owns the imperative media
lifecycle (`MediaRecorder`/`MediaStream`/chunk buffer as commented refs; `status`/`error`
as local state). Detects missing `navigator.mediaDevices` (plain-HTTP Tailscale) and sets a
clear error instead of crashing. `chatApi.transcribe(blob, mimeType)` added to `api.ts`
following the existing upload FormData pattern. Mic button added to the composer's button
column (lucide `Mic`/`Square`+pulse/`Loader2`): toggles record/stop, appends the transcript
(space-joined, never replaces, never auto-sends), refocuses the textarea, allowed while
streaming, disabled only while transcribing; `error` shown as inline red text above the row.

**Frontend hook test — NOT written (deliberate):** the app package has zero frontend test
infrastructure (no vitest/jest, no jsdom, no testing-library, no `test` script anywhere in
the monorepo — only the api package has tests, via `node:test`). Writing the requested
jsdom hook test would mean standing up an entire frontend test stack, a new monorepo-wide
pattern that STANDARDS says to escalate. Deferred as a follow-up; the recorder's browser
behavior is covered by the QA Flows. Backend route tests are written (infra existed).

**Docs:** PRODUCT.md (voice input added to What's Built, with key + secure-context caveats),
PRODUCT_ZOOMED.md (new "Voice Input (Composer Dictation)" behavior-contract section),
ENGINEERING.md (new Voice Input / Transcription subsystem bullet, flagged as the first
direct third-party AI API call), ENGINEERING_ZOOMED.md (new section: multipart→FormData/Blob
forwarding on Node globals, the Buffer→Uint8Array BlobPart hop, 25 MB cap, model-constant
location, refs-for-media-objects, secure-context detection).
