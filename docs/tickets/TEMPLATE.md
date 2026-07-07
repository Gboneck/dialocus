# T-NNN: Title

<!-- Optional: pin this ticket's runner effort by adding a line reading
       Effort: <level>
     (one of low/medium/high/xhigh/max) at column 0, conventionally directly
     under the title. Without it, the project / global ticket-effort setting
     applies. The example above is indented on purpose — the runner greps for
     the marker at column 0, so an unedited template never matches. -->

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

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement.
     Do not write test files, test utilities, or test infrastructure based on this section.
     These flows will be verified by a separate gstack QA agent after your implementation is complete. -->

Describe user-facing flows that can be verified in a browser. Write each as a plain-English description of what the user does and what should happen — no step/expected pairs needed.

Example:
- User can create a new project and it appears in the projects list
- User can open a thread and send a message; the response streams in

If this ticket has no meaningful browser-verifiable behavior, write: N/A

## Changes

<!-- Required: fill this in before closing the ticket -->
