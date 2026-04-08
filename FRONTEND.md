# Frontend Design Standards

*Canonical reference for all projects. Agents read this before touching UI.*


---

## Feedback

**Every action MUST have feedback. If there is no feedback it is BROKEN.** Every button click, form submit, toggle, delete, save — the user must see something change. A loading spinner, a success message, a state transition, a disabled state. Silent actions are bugs, not features.

**How to provide feedback:**
1. **Button disabled or loading state** — immediately on click. The button should show a spinner or become disabled so the user knows something is happening and can't double-fire.
2. **Show toast or update view when finished** — success or error. The user needs to know it worked or why it didn't.
3. **Reload or manually update React Query cache if applicable** — `invalidateQueries` or `setQueryData` so the UI reflects the new state without a full page reload.
4. **Update Zustand store if applicable** — if the action changes client state, update it immediately. Don't wait for a refetch.

## Visual Hierarchy

**Whitespace is the primary separator.** Borders are a crutch. When you use space and typography correctly, the result feels calm and confident. Reach for whitespace first, borders second, backgrounds never.

**No gray backgrounds.** Do not use gray or colored background panels to create visual grouping. Use whitespace and typography instead.

**Headings bind downward, not upward.** More space above a heading (separating from previous content) than below it (binding to what it introduces). Gestalt proximity — the heading introduces what follows.

**Spacing is owned by the child, not the parent.** A heading knows "I need 32px above, 8px below." A paragraph knows "I need 16px above." The parent just stacks. Flex `gap` says "all children are equally related" — almost never true.

**When gap IS appropriate:** Truly uniform siblings — grid of thumbnails, row of buttons, tag list. Genuine peers with identical relationships to each other.

---

## Cards

**Avoid cards unless there is a strong reason.** Most things that look like cards should be sections with headings and space.

**A card earns its existence when it:**
- Represents a discrete, actionable object (something you'd pick up, move, dismiss, click into)
- Needs to travel across contexts (list, detail view, search result)

**A card is fake when it:**
- Just groups labels and values — that's a section, use heading + space
- Wraps already-structured content (table, form)
- Exists because the designer didn't commit to a layout

**Nesting test:** If you want card-in-card, one of them shouldn't be a card.

---

## Borders and Dividers

**Faint horizontal borders work for full-width list items.** A thin low-contrast line creates a rail for the eye across the row. Scales better than space alone for long lists.

**Horizontal dividers work when:**
- Items span full width
- Items are rows, not blocks (content reads left-to-right)
- List is long enough that space alone would waste screen or blur together

**Horizontal dividers don't work when:**
- Items are cards/blocks with internal composition
- Items are short/stacked vertically
- Section headings already break things up

---

## Layout

**Never set flex containers to stretch unless there is a good reason.** Default alignment should be start. Stretch makes everything fill its container, which is rarely what you want and creates visual noise.

---

## Components

**Use shadcn for anything that isn't a div.** Buttons, inputs, selects, dialogs, dropdowns, tooltips — use shadcn/ui components. Don't hand-roll interactive components. Reserve raw divs and spans for layout and grouping only.

---

## Buttons

**Reserve primary (filled) buttons for limited scenarios where you want to draw the user's eye.** One primary action per visible area at most. Everything else uses outline or text/ghost buttons.

**Hierarchy:**
1. **Primary (filled)** — the one thing you most want the user to do. Rare.
2. **Outline** — standard interactive actions. Most buttons are this.
3. **Text/ghost** — low-emphasis actions, secondary controls, inline actions.

If you have more than one primary button visible at a time, you have zero primary buttons.

---

## Information Architecture

**Match user mental model, not data model.** Start with data model matching mental model. Diverge only when technical reality forces it. The API layer should restore the mental model — always speak the user's language.

**Progressive disclosure.** Show what's needed now, reveal complexity as they go deeper.

---

## Modals, Drawers, and Panels

The choice is a constraint decision, not a preference:

- **What are the space needs?** Modal is flexible; drawer is width-constrained.
- **Does the user need to cross-reference the root page?** Drawer yes, modal no.
- **Does this view demand attention?** Modal blocks; drawer coexists.
- **Full page when:** content needs its own place in navigation, or would be too condensed otherwise.

**Multiple access patterns to the same entity are fine** — as long as they feel like zoom levels, not alternate realities. Modal = summary. Full page = detail. Same data, context determines presentation.

---

## Page Patterns

1. **List / detail** — list is its own page, one entity type. Detail can be panel on list or own page.
2. **Dashboard** — at most one. The only view with permission to cross entities. Details as panels/modals.
3. **Wizard / workflow** — own page or modal. Auto-save draft to handle premature close.
4. **Immersive** — content becomes the interface. Chrome disappears. Supporting views (settings, search, chat) are overlays. Nothing leaves the page; everything comes to you. Encyclopedia/interlinked content delivered as overlay on the immersive view.
5. **Omni-search** — always a modal. Cross-entity, heterogeneous results.
6. **Chat** — panel or dialog preferred. Full page only if conversation is the primary task.

Patterns compose. Immersive as base, encyclopedia as overlay, chat as panel.

---

*Still to formalize: motion/animation, information density, color system, forms, mobile-first vs responsive, accessibility, sort/filter patterns.*

---

State management MUST follow these requirements.
- Data from server MUST be managed with react-query. The only exception is draft state which can be managed with Zustand
- Zustand for everything else. Group state into stores based on domain and functionality.
- Exceptions: 1. ONLY base components in ui design system may use local state. 2. If refs needed to avoid render lifecycle, you MUST explain why in comments.