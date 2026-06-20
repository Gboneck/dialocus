# T-081: PWA installability (Add to Home Screen, standalone launch)

## Goal
Make Dialocus installable as a PWA so Neal can add it to the Pixel 10's home
screen and launch it as a standalone app (no browser chrome). Today there is no
web app manifest, no service worker, and no icons, so Chrome offers no install
path.

Context that makes this simple now: Dialocus runs **on-device over `localhost`**
(see T-080) — a secure context — so the only PWA prerequisites are a manifest, a
service worker with a fetch handler, and icons. No HTTPS/tunnel work is needed.

**Runtime constraint that drives the whole design:** Dialocus is served by the
**Vite dev server** (`pnpm dev`, frontend on :3060, API proxied to :3061 — see
`packages/app/vite.config.ts`). It is *not* a production build. So the PWA must
be installable **in Vite dev mode**, and the service worker must **not** break the
proxied backend (`/api`, `/ws`, `/events`).

## Work

Use **`vite-plugin-pwa`** (add as a `devDependency` of `@dialocus/app` — it is
build/dev tooling, no runtime dependency added to the app bundle).

### 1. Configure the plugin in `packages/app/vite.config.ts`
- Add `VitePWA({ ... })` to `plugins`.
- `registerType: 'autoUpdate'` (single-user tool — no update-prompt UX wanted).
- `devOptions: { enabled: true, type: 'module' }` — **required**, because the app
  runs in dev mode; without this the SW/manifest aren't served by `vite` and
  install is impossible.
- `manifest`:
  - `name: 'Dialocus'`, `short_name: 'Dialocus'`
  - `description: 'Conversational IDE for Claude Code'`
  - `display: 'standalone'`, `start_url: '/'`, `scope: '/'`
  - `theme_color: '#111827'`, `background_color: '#111827'` (matches the
    `bg-gray-900` shell in `index.html` — dark, no white flash on launch)
  - `icons`: 192×192, 512×512, and a 512×512 `purpose: 'maskable'` entry (see §3).
- **Workbox / SW scope guard (critical):** the SW must never intercept or cache
  the backend. Set `workbox.navigateFallbackDenylist` to exclude `^/api`,
  `^/events`, `^/ws`, and do **not** add runtime caching for those paths. Precache
  only the built front-end assets. (WebSockets aren't interceptable by a SW fetch
  handler, but SSE `/events` and `/api` GETs are — they must stay live, never
  served from cache.) Verify a streaming turn still works with the SW active.

### 2. `packages/app/index.html`
- Add `<meta name="theme-color" content="#111827" />`.
- Add iOS-friendly metas for completeness (harmless on Android):
  `apple-mobile-web-app-capable`, `apple-mobile-web-app-status-bar-style`
  (`black-translucent`), and `<link rel="apple-touch-icon" href="/apple-touch-icon.png" />`.
- The manifest `<link>` is injected by the plugin — do not hand-add it.

### 3. Icons — `packages/app/public/` (no `public/` dir exists yet; create it)
No icon assets exist anywhere in the repo. Author **one** source and generate the
raster set from it:
- Source: `public/icon.svg` — a simple, confident monogram: a rounded-square
  `#111827` field with a single light **"D"** glyph (use the app's existing accent
  — green `#22c55e`/gray family already in the UI; pick one, keep it minimal). No
  gradients, no photo-real effects, no AI-slop ornamentation.
- Generated, committed PNGs (the manifest/`index.html` reference these):
  - `public/pwa-192x192.png`
  - `public/pwa-512x512.png`
  - `public/maskable-512x512.png` — same mark with **safe-zone padding** (mark
    within the centre ~80% so Android's adaptive mask doesn't clip it)
  - `public/apple-touch-icon.png` — 180×180
- Generation mechanism is the agent's choice (e.g. `@vite-pwa/assets-generator`
  via `npx`, `sharp`, or ImageMagick) **as a one-shot** — do not add an
  image-processing package to `dependencies`/`devDependencies`. What matters is the
  committed PNG outputs.

### Out of scope (do NOT build here)
- **Push API / closed-app push** — no `push`/VAPID/backend push path. The
  turn-complete notification is the separate **T-082** and uses the foreground
  Notifications API, not the SW push handler.
- Offline support beyond what Workbox precache gives for free. This app is useless
  offline (it drives a local server); don't invest in offline UX.

## Verification
- `pnpm --filter @dialocus/app build` and `typecheck` stay clean.
- In Chrome on the Pixel (or desktop Chrome at `localhost:3060`): DevTools →
  Application shows a valid manifest + a registered, activated service worker, and
  Chrome offers **Install / Add to Home Screen**.
- Launched from the home screen, the app opens **standalone** (no URL bar), dark
  background, correct icon.
- **Regression check:** open a thread, send a message — the streamed response
  (WebSocket turn) and any SSE still work with the SW active; no `/api` response is
  served stale from cache; no console errors.

---

## Doc Changes

**PRODUCT.md** — UPDATE. "What's Built" should note the app is an installable PWA
(Add to Home Screen, standalone launch) on the on-device localhost setup.

**PRODUCT_ZOOMED.md** — UPDATE only if you add a short subsection; otherwise the
one-line "What's Built" note in PRODUCT.md suffices. State the deliberate scope:
installable shell, **no** offline support, **no** push.

**ENGINEERING.md** — UPDATE. Add a brief bullet: `vite-plugin-pwa` provides the
manifest + Workbox SW; `devOptions.enabled` is on because the app is served by the
Vite dev server; the SW denylists `/api`, `/events`, `/ws` so the proxied backend
is never cached. Note icon assets live in `packages/app/public/`.

**ENGINEERING_ZOOMED.md** — UPDATE only if the Workbox denylist/dev-mode reasoning
needs the longer form; the sharp edge worth recording is "SW must not cache the
proxied backend, and must run under Vite dev."

## QA Flows
- User opens the app in Chrome and is offered "Add to Home Screen" / Install.
- After installing, launching from the home screen opens Dialocus full-screen
  (standalone) with the app icon and dark theme — no browser address bar.
- With the app installed/SW active, the user opens a thread and sends a message;
  the response still streams in normally and there are no stale/broken API calls.

## Changes

<!-- Required: fill this in before closing the ticket -->
