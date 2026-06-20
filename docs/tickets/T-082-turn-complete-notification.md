# T-082: Notify when a turn finishes while the tab is backgrounded

## Goal
When Neal sends a message and walks away (switches tabs / backgrounds the PWA), he
should get an OS notification when Claude's turn finishes — so he doesn't have to
sit watching the stream. This is the whole point of the phone-on-the-desk workflow.

**Scope tier (deliberate):** the **backgrounded-tab** tier — fire a foreground
`new Notification()` from the running page when a turn completes and
`document.hidden` is true. This is ~1 hook. It does **not** require the Push API,
VAPID keys, a service-worker push handler, or any backend change — those would be
needed only to notify with the app *fully closed*, which is out of scope (Neal
realistically leaves the PWA backgrounded, not killed).

Depends on **T-081** only softly: the notification reuses the PWA icon
(`/pwa-192x192.png`) for its `icon`. If T-081 hasn't landed the OS falls back to a
default icon — not a hard blocker — but queue T-081 first.

## Where turns complete
`packages/app/src/hooks/useThreadChat.ts` already exposes the lifecycle callbacks.
A turn ends when the WS `'done'` event fires (`onDone`) or an `'error'` event fires
(`onError`). These are wired in `packages/app/src/components/message-panel.tsx`
(`onDone` at ~L89, `onError` at ~L85). `thread.title` is available there for the
notification body.

## Work

### 1. New hook — `packages/app/src/hooks/use-turn-notification.ts`
Per FRONTEND.md ("put logic in hooks; components stay thin"), encapsulate all
Notification-API logic here. Suggested surface:

```ts
function useTurnNotification(): {
  // Call from a user gesture (e.g. on send) to request permission once.
  ensurePermission: () => void
  // Call when a turn finishes; no-ops unless the tab is hidden + permission granted.
  notifyIfBackgrounded: (args: { title: string; body: string }) => void
}
```

Behavior contract:
- **Feature-detect.** If `!('Notification' in window)`, every method is a safe
  no-op (older/embedded webviews).
- **Permission requested on a user gesture, exactly once.** `ensurePermission()`
  calls `Notification.requestPermission()` **only when** `Notification.permission
  === 'default'`. Never re-prompt when it's `granted` or `denied` (the browser
  remembers a denial; nagging is a bug). Requesting must be tied to a gesture —
  call it from the send handler, not on mount (mount-time requests are unreliable
  / blocked).
- **Fire only when backgrounded.** `notifyIfBackgrounded` does nothing unless
  `Notification.permission === 'granted'` **and** `document.hidden` is true. When
  the tab is focused, the on-screen status already shows completion — a
  notification would be noise.
- **Construct the notification:** `new Notification(title, { body, icon:
  '/pwa-192x192.png', tag: <threadId> })`. Use the threadId as `tag` so a second
  completed turn in the same thread replaces rather than stacks.
- **Click focuses the app:** set `notification.onclick = () => { window.focus();
  notification.close() }`. (Navigating to the specific thread is a nice-to-have;
  `window.focus()` is the required behavior. If you wire navigation, do it without
  adding cross-module coupling — passing the threadId through is fine.)
- Refs vs state: this hook holds no render state. If you keep any mutable handle in
  a ref, comment why (FRONTEND.md rule). Most likely it needs neither.

### 2. Wire into `message-panel.tsx`
- Call `ensurePermission()` inside the existing `handleSend` (a genuine user
  gesture) — so the first time Neal sends a message he's asked once.
- In `onDone`: `notifyIfBackgrounded({ title: 'Dialocus', body: \`"${thread?.title
  ?? 'Thread'}" — response ready\` })`.
- In `onError`: `notifyIfBackgrounded({ title: 'Dialocus', body: \`"${thread?.title
  ?? 'Thread'}" — finished with an error\` })`.
- No visual UI is required for v1 (no toggle, no bell icon). The permission prompt
  is the only surface. (A future explicit toggle is a possible follow-up, not this
  ticket.)

### Out of scope
- Push API / closed-app push / VAPID / SW push handler / any backend change.
- A notifications settings toggle or in-app preference (rely on the browser's own
  per-site permission for now).
- Sound/vibration customization.

## Verification
- `pnpm --filter @dialocus/app build` and `typecheck` stay clean.
- Manual: send a message, switch to another tab/app before it finishes → on
  completion an OS notification appears with the thread title; clicking it focuses
  Dialocus. With the tab focused, **no** notification fires (status dot already
  shows it). Denying permission once → never prompted again, app otherwise
  unaffected.

## Doc Changes

**PRODUCT.md** — UPDATE. "What's Built": note turn-complete notifications fire when
the tab is backgrounded (foreground Notifications API; permission requested on
first send; no closed-app push).

**PRODUCT_ZOOMED.md** — UPDATE with the behavior contract's non-obvious rules:
backgrounded-only (`document.hidden`), permission requested once on a user gesture,
`tag = threadId` dedupe, click-to-focus, and the explicit non-goal (no Push API /
closed-app delivery).

**ENGINEERING.md** — UPDATE. One bullet: `use-turn-notification` hook holds the
Notifications-API logic; fired from `message-panel`'s `onDone`/`onError`; gated on
`document.hidden` + granted permission; no SW/backend involvement.

**ENGINEERING_ZOOMED.md** — UPDATE only if the gesture-timing/permission-state
nuance warrants the long form (why `requestPermission` is on send, not mount).

## QA Flows
- User sends a message, backgrounds the tab/app, and when the response completes an
  OS notification appears titled "Dialocus" with the thread title; clicking it
  brings Dialocus to the foreground.
- With the tab focused and visible, completing a turn shows the normal on-screen
  result and does **not** raise a notification.
- The first time the user sends a message they're asked for notification permission
  once; declining doesn't prompt again and the rest of the app works normally.

## Changes

- **New hook `packages/app/src/hooks/use-turn-notification.ts`** — encapsulates all
  Notifications-API logic. `ensurePermission()` calls `Notification.requestPermission()`
  only when `Notification.permission === 'default'` (never re-prompts granted/denied).
  `notifyIfBackgrounded({ title, body, tag })` constructs `new Notification(...)` with
  `icon: '/pwa-192x192.png'` and the click-to-focus handler, but no-ops unless
  permission is `granted` **and** `document.hidden`. Feature-detected: every method is a
  safe no-op when `'Notification'` isn't in `window`. Holds no render state, so no refs.
- **`packages/app/src/components/message-panel.tsx`** — calls `ensurePermission()` from
  `handleSend` (the user gesture), and `notifyIfBackgrounded(...)` from `onDone`
  (`"<title>" — response ready`) and `onError` (`"<title>" — finished with an error`),
  both tagged with `params.threadId`. Title falls back to `'Thread'` when unset.
- **Docs:** PRODUCT.md "What's Built", a new "Turn-Complete Notifications" section in
  PRODUCT_ZOOMED.md, and an ENGINEERING.md bullet. ENGINEERING_ZOOMED.md left untouched
  (the gesture-timing nuance is captured in PRODUCT_ZOOMED).

`tsc --noEmit` and `pnpm --filter @dialocus/app build` both clean.
