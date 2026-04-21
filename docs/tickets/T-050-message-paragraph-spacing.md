# T-050: Message paragraph spacing

## Goal
Assistant messages currently render as a wall of text — no space between paragraphs, lists, or headings. Add sensible default spacing so markdown content in chat bubbles is readable.

## Root Cause
`packages/app/src/components/message-feed.tsx` already applies `prose prose-invert prose-sm max-w-none` to the markdown wrapper (lines 34 and 93), but `@tailwindcss/typography` is not installed or registered in `packages/app/tailwind.config.js`. The `prose*` classes are therefore unknown and do nothing. Tailwind's Preflight zeros `<p>`/`<ul>`/`<h*>` margins, which is why paragraphs collapse together.

## Work

1. Install `@tailwindcss/typography` as a dev dependency in `packages/app` (pnpm, matching the rest of the workspace).

2. Register the plugin in `packages/app/tailwind.config.js`:
   ```js
   plugins: [require('@tailwindcss/typography')],
   ```

3. Verify visually in the browser (dev server) that assistant messages now have readable spacing between paragraphs, bullet lists, and headings. `prose-sm` should give compact-but-breathing defaults — no further tuning expected.

4. If — and only if — the default `prose-sm` spacing looks wrong in the chat bubble, tune via `theme.extend.typography` in `tailwind.config.js`. Do not add custom CSS in `index.css` or inline classes; keep the configuration in one place.

5. Do NOT change the `prose prose-invert prose-sm max-w-none` usage in `message-feed.tsx`. It's already correct — it just needs the plugin behind it.

## Non-Goals
- Do not restyle user messages (they use `whitespace-pre-wrap` on plain text, not markdown — leave as-is).
- Do not touch the streaming bubble layout, avatars, or any other message-feed structure.
- Do not add a custom markdown renderer or swap `react-markdown`.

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

- Open a thread and send a message that produces a multi-paragraph markdown reply (or view an existing thread with a long assistant message). Paragraphs should have visible vertical space between them. Bulleted and numbered lists should have breathing room around them. Headings, if present, should sit closer to the content below them than the content above (standard prose behavior).
- Stream a new assistant response. The streaming bubble should render with the same spacing as a finalized message — no jump when streaming completes.
- User messages (plain text, `whitespace-pre-wrap`) should look unchanged.

## Changes

**Doc changes:** No doc updates needed. This is a pure frontend styling fix — no state machines, business rules, data shapes, or engineering architecture changed. The `prose prose-invert prose-sm max-w-none` classes in `message-feed.tsx` were already documented as intentional; the only missing piece was the plugin registration.

**Files changed:**
- `packages/app/package.json` — added `@tailwindcss/typography ^0.5.19` to devDependencies
- `packages/app/tailwind.config.js` — added `require('@tailwindcss/typography')` to plugins array
