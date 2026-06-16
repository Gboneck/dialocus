# T-068: Mobile chat UX — drawer sidebar + touch-usable chat loop

## Goal

Make the **core chat loop usable on a phone in portrait (~390px)**: open the app, pick a thread, read it, reply. Today the app is desktop-only — the fixed 256px sidebar is always rendered and leaves ~130px for chat, the composer textarea swallows the screen, and several controls are hover-only (unreachable on touch).

Scope is deliberately **chat-first**. The heavy config screens (Project Settings tabs, Secrets, Deploy, the bootstrap wizard) are **out of scope** for this ticket — they remain desktop-shaped. They get follow-up tickets (see Follow-ups). Desktop (md and up) behavior must be **visually unchanged** by this ticket.

Breakpoint: use Tailwind's `md` (768px) as the divide. Below `md` = mobile drawer mode; `md`+ = today's static two-column layout.

## Work

### 1. Sidebar drawer state (`packages/app/src/store.ts`)

Add transient UI state for the mobile drawer to the existing Zustand store (do **not** persist it — exclude from `partialize`):

- `isSidebarOpen: boolean` (default `false`)
- `openSidebar()`, `closeSidebar()`, `toggleSidebar()`

Per STANDARDS state rules, this lives in Zustand (not local component state) because both `App` (hamburger, scrim) and navigation in `project-sidebar.tsx` need to read/write it without prop drilling.

### 2. Responsive shell (`packages/app/src/app.tsx`)

Currently: `flex` row with a static `w-64` sidebar div + `flex-1` main content. Change to:

- **Mobile top bar** (`md:hidden`), rendered at the top of the main-content column, above `<Outlet />`: a thin header (~48px) containing, left-to-right, a hamburger button (`Menu` icon from lucide-react) that calls `toggleSidebar()`, the "Dialocus" link to `/`, and the "Settings" link to `/settings`. This replaces, on mobile, the title/Settings header that currently lives at the top of the sidebar (which is now hidden when the drawer is closed).
- **Sidebar as drawer on mobile, static on desktop:**
  - `md`+: unchanged — static `w-64 flex-shrink-0` column, no transform, no scrim, always visible.
  - below `md`: `fixed` left drawer (`w-64`, full height, above content via z-index). Closed = translated off-screen (`-translate-x-full`); open = `translate-x-0`. Animate with a `transition-transform`. When open, render a full-screen backdrop **scrim** behind the drawer (semi-transparent) that calls `closeSidebar()` on tap.
- **Auto-close on navigation:** subscribe to the router location (TanStack Router `useRouterState`/`useLocation`) and call `closeSidebar()` whenever the pathname changes, so tapping any project/thread/new-thread link closes the drawer without wiring every link individually. This is the single, traceable close path for navigation.

Keep the existing sidebar header (Dialocus title + Settings) visible inside the drawer/static sidebar as today — it's fine for it to appear both in the drawer and (on mobile) in the top bar, or you may hide the in-sidebar header on mobile (`md:flex`) to avoid duplication. Pick one and keep it clean.

### 3. Touch-usable sidebar (`packages/app/src/components/project-sidebar.tsx`)

Hover-only controls are invisible on touch. Make the per-row actions reachable on mobile:

- The project-row actions (`+` new thread, `X` delete) and the thread-row delete button currently use `hidden group-hover:flex` / `hidden group-hover:flex`. On mobile they must be **always visible** (e.g. `flex md:hidden md:group-hover:flex` — shown by default below `md`, hover-gated at `md`+). Desktop hover behavior must not change.
- Ensure the tap targets for these icon buttons and the thread/project rows are comfortable on touch (rows already have padding; the `w-5 h-5` icon buttons should get a larger hit area on mobile — bump to at least ~36–44px effective tap target below `md`).

### 4. Composer fits a phone (`packages/app/src/components/composer.tsx`)

- The textarea is `rows={6}`, which on a phone pushes the message feed off-screen. Make its height responsive: short on mobile (≈3 rows), `6` on `md`+. Since `rows` is not responsive, drive height with responsive `min-h-*` classes (and keep `rows` as a sensible fallback). The textarea must not require the page to scroll horizontally.
- The action buttons (`stop`, attach, compress) are `w-8 h-8` (32px) — below the touch minimum. Bump to a ≥44px tap target on mobile (`md`+ may stay as-is). Keep them in the existing vertical stack; they must not overflow the composer width at 390px.
- Verify drag/drop/paste handlers are untouched (they're desktop niceties; just don't break them).

### 5. Chat bubbles use the width (`packages/app/src/components/message-feed.tsx`)

- The bubble cap `max-w-[75%]` wastes space on a narrow screen. Make it responsive: `max-w-[85%] sm:max-w-[75%]` (wider on phone, unchanged on larger screens). Applies to the user/AI `MessageBubble` width.

### 6. Mode indicator coexists with the top bar (`packages/app/src/components/message-panel.tsx`)

The mode/status indicator is `absolute top-3 right-3` relative to the MessagePanel root. Because the mobile top bar sits **above** MessagePanel in the main-content column, the absolute indicator is positioned relative to the chat area (below the bar) and should not collide. **Verify this at 390px** — if it overlaps the top bar or the first message, nudge it (e.g. keep it right-aligned and ensure adequate top offset). No functional change to mode/status logic.

### Non-goals (do not do in this ticket)

- No changes to Project Settings / tickets / context / Secrets / Deploy tabs (`project-settings.tsx`), Global Settings, or the bootstrap wizard layout for mobile. They stay desktop-shaped.
- No new dependencies. Use Tailwind responsive prefixes + lucide-react icons already in the project.
- Do not change desktop (`md`+) appearance.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

Update these files when your ticket changes how something works — a state machine, a business rule, data shape, or a non-obvious constraint. The test: would someone reading the docs now have an accurate mental model of what you just built? If not, fix it.

Likely relevant here: ENGINEERING(_ZOOMED).md should note the responsive shell pattern (mobile = off-canvas drawer below `md`, static two-column at `md`+; drawer state in the app Zustand store; auto-close on route change). PRODUCT.md's "dark Slack-like UI" line could note mobile chat support. If you decide a file needs no change, say why.

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement.
     Do not write test files, test utilities, or test infrastructure based on this section.
     These flows will be verified by a separate gstack QA agent after your implementation is complete. -->

Verify at a phone-portrait viewport (~390px wide) unless noted:

- At ~390px, the sidebar is hidden by default and a top bar with a hamburger is visible; the chat area uses the full width.
- Tapping the hamburger slides the sidebar in over the content with a backdrop; tapping the backdrop closes it.
- With the drawer open, tapping a thread navigates to that thread AND the drawer closes automatically; the conversation fills the width.
- In the drawer (on mobile), the per-project "+" (new thread) and delete controls and the per-thread delete control are visible without hovering, and are tappable.
- The composer textarea is short enough that recent messages remain visible above it; the attach/compress/stop buttons are easy to tap and don't overflow the screen edge.
- Sending a message works on mobile: the user bubble appears, the response streams in, and bubbles use most of the screen width.
- The mode/status indicator is visible and does not overlap the top bar or the first message.
- At desktop width (≥768px), the layout is unchanged: static sidebar, no hamburger, no top bar, hover-reveal row actions still work.

## Changes

Made the core chat loop usable at phone-portrait (~390px) with Tailwind's `md` (768px) as the divide; desktop (`md`+) is visually unchanged.

- **`store.ts`** — added transient `isSidebarOpen` + `openSidebar`/`closeSidebar`/`toggleSidebar` to the app Zustand store; **excluded from `partialize`** so the drawer never persists.
- **`app.tsx`** — responsive shell. The sidebar is the original static `w-64` column at `md`+; below `md` it's a `fixed` off-canvas drawer (`-translate-x-full` ↔ `translate-x-0`, `transition-transform`) with a `md:hidden` tap-to-close scrim. A `md:hidden` top bar (hamburger + Dialocus + Settings) replaces the in-sidebar header on mobile (header is `hidden md:flex`). Auto-close on navigation is wired once via `useRouterState` pathname subscription + effect → `closeSidebar()`. `<Outlet/>` wrapped in `flex-1 min-h-0` so route components fill below the top bar.
- **`project-sidebar.tsx`** — per-project `+`/delete and per-thread delete are `flex md:hidden md:group-hover:flex` (always visible on touch, hover-gated on desktop) with `w-9 h-9 md:w-5 md:h-5` tap targets.
- **`composer.tsx`** — textarea height responsive via `min-h-[4.5rem] md:min-h-[9rem]` (`rows={3}` fallback, since `rows` isn't responsive) + `min-w-0`; stop/attach/compress buttons `w-11 h-11 md:w-8 md:h-8`. Drag/drop/paste handlers untouched.
- **`message-feed.tsx`** — bubble cap `max-w-[85%] sm:max-w-[75%]`; feed top padding `pt-12 md:py-4` so the absolute mode indicator clears a right-aligned first message on the full-width mobile feed.
- **`message-panel.tsx`** — no change; the mode indicator is positioned relative to the chat area (below the top bar), verified not to collide (the feed's mobile top padding handles first-message overlap).

**Docs:** PRODUCT.md + PRODUCT_ZOOMED.md note mobile chat support (drawer below `md`, config screens stay desktop-shaped). ENGINEERING.md + ENGINEERING_ZOOMED.md document the responsive shell pattern (drawer state in Zustand, auto-close on route change, the breakpoint conventions and tap-target sizes).

---

## Follow-ups (not part of this ticket)

- Mobile layout for Project Settings tabs (overview / tickets / context / secrets / deploy).
- Mobile layout for the bootstrap wizard modal and Global Settings.
