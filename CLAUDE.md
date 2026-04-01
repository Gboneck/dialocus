# CLAUDE.md

Read PRODUCT.md and ENGINEERING.md for project-specific context.

## Standards
Read these before any writing code:
- `FRONTEND.md` — Frontend design standards (read before UI work)
- `STANDARDS.md` — Engineering standards (read before any code)

## Context Files
These files contain additional context. Read them AS NEEDED — do not load all upfront.
- PRODUCT.md — product overview, business rules, what's built vs missing
- PRODUCT_ZOOMED.md - in-depth details of product concerns
- ENGINEERING.md — how the system works, data flows, patterns
- ENGINEERING_ZOOMED.md - specific implementation details

These engineering principles matter more than anything else.

## Naming

Someone reading the code should know what the variable is and what it's for without looking at its definition.
Literally nothing matters more than choosing good names.

## Abstraction

The purpose of abstraction is to compress operational details into a signature that conveys their purpose. If an abstraction doesn't do this effectively, it is the wrong abstraction.

