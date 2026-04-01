# T-033: Create ticket template

## Goal
Create `docs/tickets/TEMPLATE.md` — the base format for all new tickets. The template bakes the doc update requirement into every ticket file so executing agents always see it.

## Work

Create `docs/tickets/TEMPLATE.md` with this exact content:

```markdown
# T-NNN: Title

## Goal
What this ticket accomplishes and why.

## Work
What needs to be done.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

Update these files when your ticket changes how something works — a state machine, a business rule, data shape, or a non-obvious constraint. The test: would someone reading the docs now have an accurate mental model of what you just built? If not, fix it.

If nothing needed updating, say why.

## Changes

<!-- Required: fill this in before closing the ticket -->
```

## Notes
- This is the only change in this ticket. Do not touch CLAUDE.md or any other file.
- The `## Changes` section is filled in by the executing agent, not the ticket writer.
