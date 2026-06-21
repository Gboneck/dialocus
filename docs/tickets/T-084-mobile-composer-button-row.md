# T-084: Mobile composer — move action buttons below input, enlarge, add Send

## Goal
On mobile, the composer's action buttons (Mic, Paperclip, Compress, Stop) sit in a
narrow vertical column to the **right** of the textarea, squeezing the input and
giving small, fiddly thumb targets. Make them easy to thumb: move the buttons to a
full-width **row below** the textarea, enlarge them, and add an explicit **Send**
button (mobile has no Shift key, so Enter-to-send is unreliable on soft keyboards —
a Send button is the natural primary action).

**Scope is mobile only (`< md`). Desktop (`md` and up) must remain visually and
behaviorally unchanged** — right-side column, 32px icon-only buttons, no Send button,
Enter-to-send. This is a responsive change inside one component, not a redesign of
desktop.

## Work

All changes are in `packages/app/src/components/composer.tsx`. No prop or API changes.

### Layout
- The textarea + buttons currently live in a single `flex items-end gap-2` row
  (composer.tsx:160), with the textarea (`flex-1`) and a `flex flex-col` button
  column to its right. Make this container stack vertically on mobile and keep the
  current side-by-side row on desktop: `flex flex-col ... md:flex-row md:items-end`.
- The button container changes from a vertical column to a **horizontal, full-width
  row on mobile** and stays a vertical column on desktop:
  `flex flex-row w-full gap-2 md:flex-col md:w-auto md:gap-1`.
- On mobile, buttons share the row width equally (`flex-1`) so they fill the width;
  on desktop they keep their fixed `w-8 h-8` size (`md:flex-none`).

### Button sizing & content (mobile)
- Each button is a tall, thumb-friendly target: roughly `h-14` (~56px) on mobile,
  reverting to `md:w-8 md:h-8` on desktop.
- On mobile, show **icon + a short text label** stacked vertically inside each button
  (icon on top, label below) for discoverability. Labels: **Send**, **Dictate**
  (Mic; "Stop" while recording), **Attach** (Paperclip), **Compress**. Labels render
  on mobile only — hide them on desktop (`md:hidden`) so desktop stays icon-only.
- Bump the mobile icon size up slightly to match the larger button (e.g. `w-5 h-5`
  on mobile); desktop icon size unchanged.

### Send button (new)
- Add a **Send** button to the button row. It calls the existing `handleSend`.
- It is the **primary** action: filled style (one primary per area per FRONTEND.md;
  the existing buttons are ghost/icon and stay that way). Place it as the first
  (leftmost) button in the mobile row.
- Disabled when there's nothing to send: reuse existing gating — disabled when
  `!canSend` or `text.trim()` is empty (and while uploading, which `canSend` already
  covers). Disabled state must be visually clear.
- **Mobile only.** Hide it on desktop (`md:hidden`) — desktop keeps Enter-to-send and
  gets no new button. Do **not** change `handleKeyDown` / Enter-to-send behavior.

### Stop button
- The Stop button still appears only while `isStreaming` (unchanged condition). On
  mobile it joins the same row as a full-height button with an icon + "Stop" label;
  on desktop it stays as today.

### Keep unchanged
- Attachment chips row and the recorder error message stay above the input
  (they already live in the outer `flex flex-col gap-2`).
- Drag/drop, paste, file input, mic/dictation, and compress wiring — all unchanged.
- All existing `title` tooltips remain.

### Notes for the implementer
- This is a Tailwind responsive-class change; no new state, no new props.
- Verify there is no horizontal overflow at 375px with the maximum button set
  visible (Send + Dictate + Attach + Compress + Stop = 5 buttons in the row). If 5
  equal-width buttons with labels feel cramped at 375px, it's acceptable to shrink
  the label text (e.g. `text-[10px]`) — but do not drop the Send label.

---

## Doc Changes

When you are done, make an intentional decision about each doc file below and fill in
`## Changes`.

**PRODUCT.md** — Likely N/A (no product workflow or business rule changes).

**PRODUCT_ZOOMED.md** — Likely N/A.

**ENGINEERING.md** — Likely N/A (no architecture/subsystem change).

**ENGINEERING_ZOOMED.md** — If the composer's send affordances are documented
anywhere, add a one-line note that mobile now has an explicit Send button equivalent
to Enter-to-send. Otherwise N/A.

Confirm in `## Changes` which files you touched and why (or why none).

## QA Flows

- On a mobile-width viewport (~375px), open a thread: the action buttons appear in a
  full-width row **below** the message input, each a large thumb-sized target with an
  icon and label, not a narrow column on the right.
- The mobile row includes a primary **Send** button; typing a message and tapping
  Send sends it and clears the input (same result as the desktop Enter behavior).
- The Send button is disabled when the input is empty and while an attachment is
  still uploading.
- While a response is streaming, a **Stop** button appears in the mobile row and stops
  the response when tapped.
- Mic (Dictate), Attach, and Compress buttons in the mobile row work exactly as before
  (record/transcribe, file picker, compress thread).
- At desktop width (`md`+), the composer is unchanged: buttons remain a compact
  icon-only column to the right of the input, and Enter still sends.

## Changes

**`packages/app/src/components/composer.tsx`** — The implementation. Added `Send` to
the lucide import; added three shared class-string consts (`BUTTON_BASE`, `ICON_SIZE`,
`LABEL_CLASS`) so all five buttons stay consistent across the two layouts. The input
container is now `flex flex-col gap-2 md:flex-row md:items-end` (textarea on top, buttons
below on mobile; side-by-side on desktop). The button container is now `flex flex-row
w-full gap-2 md:flex-col md:w-auto md:gap-1` — a full-width row on mobile, the original
column on desktop. Each button is `flex-1 md:flex-none h-14 md:w-8 md:h-8` with an icon
stacked over a `md:hidden` text label. Added a mobile-only (`md:hidden`) primary **Send**
button (filled blue, leftmost) wired to the existing `handleSend`, disabled when
`!canSend || text.trim() === ''`. Stop/Mic/Attach/Compress are unchanged in behavior;
they just gained the responsive sizing + labels. Enter-to-send (`handleKeyDown`) and all
attachment/dictation/compress wiring untouched.

**`ENGINEERING_ZOOMED.md`** — Removed the now-stale `composer buttons are
`w-11 h-11 md:w-8 md:h-8`` clause from the T-068 responsive-shell bullet and added a new
**Mobile composer action row (T-084)** bullet documenting the new row layout and the
mobile Send affordance (equivalent to Enter-to-send).

**PRODUCT.md / PRODUCT_ZOOMED.md / ENGINEERING.md** — N/A. No product workflow, business
rule, or architecture change — this is a purely responsive layout adjustment inside one
component with no prop/API change.
