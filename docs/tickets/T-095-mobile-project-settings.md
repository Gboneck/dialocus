# T-095: Mobile-usable Project Settings page

## Goal
The Project Settings page (`packages/app/src/components/project-settings.tsx` and its sub-tab components) is desktop-only today: the tab bar overflows the viewport, three modals have fixed pixel widths wider than a phone, and touch targets are too small. The app shell already handles mobile (off-canvas sidebar below `md` in `app.tsx`) — this ticket brings the settings page up to the same standard.

The primary mobile use case is the **Tickets tab**: checking run status, kicking off runs, and reading run logs from a phone. That flow must be genuinely good on mobile. Every other tab just needs to not overflow and be tappable.

Read `FRONTEND.md` before starting. Target width for verification: ~375px (iPhone). Use `md:` as the breakpoint boundary, consistent with `app.tsx`.

## Work

### 1. Tab bars scroll horizontally on mobile
- The seven-tab settings bar (`project-settings.tsx` ~line 274) must become horizontally scrollable when it doesn't fit: `overflow-x-auto` with `whitespace-nowrap` / `shrink-0` tabs, no wrapping, scrollbar visually suppressed. Desktop rendering unchanged.
- Same treatment for the four doc tabs inside the Context tab (~line 782).
- While in there: the seven tab buttons are seven copy-pasted blocks differing only in label/key. Collapse them into a mapped array like the Context tab already does.

### 2. Modals become full-screen sheets below `md`
Three modals have hard widths that overflow a phone:
- Dev server logs modal: `w-[700px]` (~line 469)
- Run-progress modal: `w-[900px]` (~line 651)
- Ticket editor modal: `w-[800px]` (~line 725)

For all three:
- Below `md`: full-screen (`inset-0`, full width/height, no rounded corners needed), header with title and a tappable close button always visible, content scrolls within.
- At `md`+: keep current appearance, but replace hard widths with `w-full max-w-[700px]`-style constraints so they never exceed the viewport at in-between sizes.

### 3. Run-progress modal: stacked layout on mobile
The two-panel layout (step-list sidebar + log panel) has no sensible narrow form. Below `md`:
- Step list collapses to a horizontally scrollable strip of step chips (status dot + label) pinned above the log panel. Ticket ID + phase status stay in the modal header.
- Log panel takes the remaining height below the strip; auto-scroll behavior unchanged.
- At `md`+: current side-by-side layout unchanged.

### 4. Ticket editor modal on mobile
- Full-screen sheet per item 2. Filename input, editor, and the Delete/Cancel/Save footer must all be reachable; the footer stays pinned at the bottom while the editor area scrolls.
- The `MarkdownEditor` gets remaining height rather than `min-h-[50vh]` if that fights the on-screen keyboard — verify by actually focusing the editor at mobile width.

### 5. Touch targets and hover-only affordances
- The per-ticket "view run logs" icon button in the queue table (~line 623) is a 14px icon styled `text-gray-600` — nearly invisible and untappable. Give it a minimum ~44px tap area (padding, not icon size alone) and a resting color readable without hover (e.g. `text-gray-400`).
- Modal `×` close buttons: minimum ~44px tap area on mobile.
- Step chips and tab buttons on mobile: at least ~40px tall.
- Do not resize desktop visuals — extend tap areas with padding/negative margin where needed.

### 6. Rows wrap instead of overflowing
At 375px, verify and fix (with `flex-wrap` or stacking) any row that overflows:
- Dev Server controls row: Start / Stop / Logs buttons + FE/BE status pills (~line 409)
- Overview action buttons: Save Settings / Sync CLAUDE.md / Cancel (~line 485)
- Page padding: reduce `p-6`/`px-6` to `p-4 md:p-6` so content gets the width back.

### 7. Sub-tab components: no overflow at 375px
Sweep `git-tools.tsx`, `secrets-settings.tsx`, `deploy-settings.tsx`, `next-steps-settings.tsx`, `this-machine-settings.tsx` at 375px. Fix anything that overflows the viewport or clips (wrap button rows, let the secrets key/value rows stack if cramped). No redesign — just "fits and tappable."

### Out of scope
- No shadcn migration, no state-management refactor (the page's `useState` sprawl violates FRONTEND.md state rules — known debt, separate ticket).
- No changes to the ticket queue table structure beyond the log-icon tap target, unless it overflows at 375px (then allow the title cell to truncate with ellipsis).
- No behavior changes — this is layout/interaction only.

### Verification (required, per STANDARDS.md Visual Review)
Walk every settings tab and all three modals in the browser at ~375px AND desktop width. Screenshot each. Nothing overflows, nothing clips, every control is reachable and tappable.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

Update these files when your ticket changes how something works — a state machine, a business rule, data shape, or a non-obvious constraint. The test: would someone reading the docs now have an accurate mental model of what you just built? If not, fix it.

If nothing needed updating, say why.

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement.
     Do not write test files, test utilities, or test infrastructure based on this section.
     These flows will be verified by a separate gstack QA agent after your implementation is complete. -->

At mobile width (~375px):
- User opens Project Settings and can reach all seven tabs by scrolling the tab bar horizontally; no tab is clipped or unreachable.
- On the Tickets tab, user taps a ticket's run-log icon; the run modal opens full-screen with a horizontal strip of step chips above the log panel. Tapping a chip shows that step's log. The close button is visible and tappable.
- User taps a ticket row; the ticket editor opens full-screen. Filename input, markdown editor, and the Delete/Cancel/Save buttons are all reachable, and saving closes the editor.
- On the Overview tab, the Dev Server controls and the Save/Sync/Cancel buttons wrap instead of overflowing; user opens the dev server Logs modal and it fills the screen with a working close button.
- On the Context tab, user can reach all four doc tabs by scrolling; the editor and Save Docs button are usable.
- Git, Next Steps, Secrets, and Deploy tabs render without horizontal overflow.

At desktop width:
- All tabs and all three modals look and behave as before (side-by-side run modal, centered dialogs).

## Changes

**Code:**
- `packages/app/src/components/project-settings.tsx` — seven tab buttons collapsed into a mapped `SETTINGS_TABS` array; both tab bars (settings + Context docs) horizontally scrollable (`overflow-x-auto scrollbar-none`, `shrink-0 whitespace-nowrap`, ≥40px tall on mobile); page padding `p-4 md:p-6`; all three modals converted from hard pixel widths to full-screen sheets below `md` (`w-full h-full` panel, `md:h-auto md:max-w-[700/800/900px] md:max-h-[80/85vh] md:border md:rounded-lg`); run modal restacks on mobile (`md:hidden` header with ticket id + phase + ×, step list becomes a horizontal chip strip above the log panel — a single DOM tree reflowed by CSS so the auto-scroll ref stays on one node); ticket editor gets a mobile-only × and the MarkdownEditor takes remaining height on mobile (`h-full md:h-auto md:min-h-[50vh]` in a `min-h-0 overflow-hidden md:overflow-y-auto` wrapper) with the footer pinned; queue log-icon button now has a `w-11 h-11` tap area with resting `text-gray-400`; modal × buttons get `p-3 -m-3` tap areas; dev-server controls and overview action rows wrap.
- `packages/app/src/index.css` — new `.scrollbar-none` utility (hides scrollbar, keeps scrollability).
- `secrets-settings.tsx` — key/value rows stack on mobile (`w-full md:w-1/3` key block, `flex-wrap`, `min-w-0` value input).
- `deploy-settings.tsx` — status line, action row, and history rows wrap.
- `git-tools.tsx`, `this-machine-settings.tsx` — button rows wrap.
- `next-steps-settings.tsx` — no change needed (verified no overflow at 375px).

**Docs:**
- PRODUCT.md, PRODUCT_ZOOMED.md, ENGINEERING.md — the "config screens stay desktop-shaped" claims updated: Project Settings is now mobile-usable; the bootstrap wizard and Global Settings remain desktop-shaped.
- ENGINEERING_ZOOMED.md — new "Mobile Project Settings (T-095)" sharp-edges bullet (single-DOM-tree run modal, MarkdownEditor `h-full` vs `md:h-auto` split, tap-target padding/negative-margin pattern, `.scrollbar-none`).

**Verified:** `tsc --noEmit` clean; walked all seven tabs and all three modals in the browser at 375×812 and 1280×800 (screenshots) — no horizontal overflow on any tab (`scrollWidth === clientWidth` at 375px throughout), no console errors, desktop rendering unchanged.
