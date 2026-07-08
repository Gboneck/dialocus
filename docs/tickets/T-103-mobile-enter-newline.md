# T-103: Enter inserts newline on mobile composer

## Goal
On mobile screen sizes, pressing Enter in the chat composer currently sends the message, which makes multi-line messages impossible from a phone keyboard. Below the `md` breakpoint the composer already renders a dedicated Send button as the primary action (T-084), so Enter-to-send there is pure downside. Change Enter to insert a newline on mobile widths while keeping Enter-to-send on desktop.

## Behavior
- **Below `md` (viewport < 768px):** Enter inserts a newline (the textarea's default behavior). The Send button is the only submit affordance. Shift+Enter also inserts a newline (unchanged).
- **At `md` and above (>= 768px):** Enter sends the message, Shift+Enter inserts a newline — exactly today's behavior.
- The breakpoint MUST be 768px to match Tailwind's `md`, because that is the same breakpoint the composer layout switches on (`packages/app/src/components/composer.tsx` — the mobile-only Send button is `md:hidden`). The invariant: Enter-to-send is disabled exactly when the visible Send button is the submit affordance, at every width.
- Resizing or rotating across the breakpoint updates the behavior live (subscribe to media query changes, don't read once on mount).
- Additionally, never submit on Enter while an IME composition is in progress (`e.nativeEvent.isComposing`) — prevents CJK/autocomplete keyboards' confirm-key from sending on desktop.

## Work
1. New hook `packages/app/src/hooks/use-desktop-width.ts` exporting `useIsDesktopWidth(): boolean` built on `window.matchMedia('(min-width: 768px)')` with a change listener (`useSyncExternalStore` is a good fit). Comment that 768px = Tailwind `md`, the breakpoint the composer layout switches on.
2. Extract the Enter-handling decision into a pure exported function so it is testable without DOM rendering, e.g.:
   ```ts
   shouldSubmitOnEnter({ key, shiftKey, isComposing, isDesktopWidth }): boolean
   ```
3. In `composer.tsx` `handleKeyDown` (currently line ~101), call the decision function; only `preventDefault()` + `handleSend()` when it returns true. All other composer behavior (disabled states, `canSend`, attachments) is untouched.

## Tests
- Unit-test `shouldSubmitOnEnter` (happy path, shift held, composing, mobile width).
- Hook test for `useIsDesktopWidth` with a mocked `matchMedia` (initial value + reacts to a change event). Follow the existing vitest patterns in `packages/app/src/hooks/*.test.ts`.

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

- At a mobile viewport width (~375px), open a thread, type text in the composer, and press Enter: a newline is inserted, the message is NOT sent. Tapping the Send button then sends it.
- At a desktop viewport width (>= 768px), type text and press Enter: the message sends immediately.
- At a desktop viewport width, press Shift+Enter: a newline is inserted, nothing is sent.

## Changes

**Code**
- **New** `packages/app/src/hooks/use-desktop-width.ts` — `useIsDesktopWidth()` over `useSyncExternalStore` + `window.matchMedia(DESKTOP_WIDTH_QUERY)`, subscribed to `change` so resize/rotation updates live. Exports `createDesktopWidthStore(matchMedia)` (injectable) and `DESKTOP_WIDTH_QUERY` for tests. The store is a lazily-built module singleton: `subscribe`/`getSnapshot` need stable identities or `useSyncExternalStore` resubscribes every render, and building on first *use* rather than at import keeps the module importable without a `window`.
- **New** `packages/app/src/components/composer-keys.ts` — pure `shouldSubmitOnEnter({ key, shiftKey, isComposing, isDesktopWidth })`.
- **Modified** `packages/app/src/components/composer.tsx` — `handleKeyDown` delegates to `shouldSubmitOnEnter`, calling `preventDefault()` + `handleSend()` only when it returns true; otherwise the keypress falls through to the textarea, which inserts the newline itself. Also passes `e.nativeEvent.isComposing`, so an IME confirm-key never sends (at any width). No other composer behavior touched.

**Tests** (10 new; app suite 28 → 38, all passing)
- **New** `packages/app/src/components/composer-keys.test.ts` — desktop Enter, Shift+Enter, mid-composition Enter, mobile Enter, mobile Shift+Enter, non-Enter keys at both widths.
- **New** `packages/app/src/hooks/use-desktop-width.test.ts` — asserts the 768px query, initial snapshot, notify-and-update on a `change` event, and listener detach on unsubscribe, against a fake `matchMedia`.

**Deviation from the ticket:** the ticket asked for "vitest patterns in `packages/app/src/hooks/*.test.ts`" and a hook test with mocked `matchMedia`. The `app` package actually runs `node --test` + `tsx` (`"test": "node --import tsx --test"`) with no vitest, no jsdom, and no React Testing Library — a hook cannot be rendered in a test here. Rather than add a DOM test stack for one hook, I followed the package's existing React/DOM-extraction pattern (`hooks/generate-next-steps.ts`, whose test file says the logic is "extracted from React/DOM and tested directly") and made the store itself injectable. Same coverage — initial value plus reaction to a change event — with no new dependencies. `useIsDesktopWidth` is left as a 2-line `useSyncExternalStore` wrapper with no logic of its own.

**Doc changes**
- `PRODUCT.md` — the mobile clause now records that Enter inserts a newline below `md` (Send button is the submit affordance) and still sends at `md`+.
- `PRODUCT_ZOOMED.md` — new `## Composer Enter Key (T-103)` section: the per-width contract, the governing invariant (Enter-to-send is off exactly where a Send button is visible, which is *why* the breakpoint is 768px), that behavior follows viewport rather than device, and the IME rule.
- `ENGINEERING_ZOOMED.md` — **corrected a now-false claim.** The T-084 bullet asserted "`handleKeyDown`/Enter-to-send is unchanged"; that sentence would have actively misled the next agent. Fixed in place and added a T-103 bullet covering the two places the 768px boundary is encoded (`md:hidden` + `DESKTOP_WIDTH_QUERY`) and the "no jsdom in this package" testing note.
- `ENGINEERING.md` — **no change, deliberately.** It documents architecture and subsystems; a responsive-behavior hook in one component is not one. The implementation detail belongs in ENGINEERING_ZOOMED, where it now lives.

**Verification**
- `pnpm -r exec tsc --noEmit` clean across all packages; app suite 38/38.
- Browser-verified against the running dev server at :3060 (no reload between widths, so this also exercises the live media-query subscription): at 375px the Send button is `display: flex` and Enter inserted a newline, producing a two-line draft with nothing sent; resized to 1280px in place, the Send button went `display: none`, `md` began matching, Enter no longer inserted a newline, and Shift+Enter did; resizing back to 375px restored newline-on-Enter. No console errors.
- The desktop probes used whitespace-only text on purpose: `handleSend` early-returns on `text.trim() === ''`, but `preventDefault()` runs first, so the suppressed newline proves the submit branch was taken **without** spending a real `claude` turn in a live thread. Enter-actually-delivers-a-message at desktop is therefore inferred (`preventDefault()` and `handleSend()` are consecutive statements on that branch), not observed end-to-end — the QA agent's flow covers that.
