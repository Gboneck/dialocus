# T-075: Tech-lead prompt must forbid editing completed tickets

## Goal

The tech-lead workflow marks a finished ticket with a `✅` prefix in
`docs/tickets/queue.txt`, but **nothing in the tech-lead prompt tells the agent
that a `✅` ticket is done and immutable.** As a result the tech-lead can edit a
ticket whose feature already shipped — which makes the spec lie about what was
actually built and wastes effort, since the code is already committed.

Encode the `✅`-means-done convention into the tech-lead prompt so the agent checks
status before touching any ticket and never edits a completed one.

## Background (where the prompt lives)

All three live in **`packages/api/src/claude-runner.ts`**:
- `DEV_FLOW_PREAMBLE` (~lines 11–23) — the `## Development Process` block prepended
  to every tech-lead/product-design turn.
- `DEV_FLOW_REMINDER` (~line 25) — the `[Remember: …]` line appended to every turn.
- the tech-lead `modePrompt` (~lines 69–73) — the system prompt that already tells
  the agent to read STANDARDS.md / FRONTEND.md and use TEMPLATE.md.

These are plain string constants composed into the prompt in `runClaude` (the
`fullPrompt`/`--append-system-prompt` assembly). This ticket only edits prompt text
— no behavior, schema, route, or UI changes.

## Work

1. **tech-lead `modePrompt`** — add a sentence establishing the rule (authoritative
   ticket-discipline location). Wording to convey (tune for fit, keep it tight):

   > Tickets marked `✅` in `docs/tickets/queue.txt`, or already implemented/committed,
   > are DONE and immutable — never edit a completed ticket. Before creating or editing
   > any ticket, check its `✅` status in `queue.txt`. New work on a shipped feature
   > means a NEW ticket, never an edit to the old one.

2. **`DEV_FLOW_REMINDER`** — append a short clause so the rule survives in long
   conversations (the preamble scrolls out of attention; the per-turn reminder
   doesn't):

   > Never edit a ticket marked `✅` done — new work = new ticket.

3. Keep the additions minimal and consistent with the surrounding prose. Do not
   restructure the existing prompt constants.

## Testing

These are prompt strings with no logic, so a behavioral test is low-value. A light
assertion is acceptable if it fits the existing test conventions for this file
(e.g. assert `DEV_FLOW_REMINDER` and the tech-lead `modePrompt` each contain the
word `✅` / "completed" so the guardrail can't be silently dropped in a future
refactor). If `claude-runner.ts` has no existing unit test and adding one would be
disproportionate, skip it and note why in `## Changes` — do not stand up new test
infrastructure for a string change.

---

## Doc Changes

When done, make an intentional decision about each and fill in `## Changes`.

**PRODUCT.md** — Likely no change (this is an internal agent-prompt guardrail, not a
user-facing product behavior). Confirm and say so.

**PRODUCT_ZOOMED.md** — Likely no change. Confirm.

**ENGINEERING.md** — Optional: the tech-lead/Next-Steps prompts aren't currently
documented as a subsystem; if there's a natural spot, a one-line note that the
tech-lead prompt enforces the `✅`-done convention is enough. Otherwise state no change.

**ENGINEERING_ZOOMED.md** — If the prompt constants in `claude-runner.ts` are
described anywhere, note the added guardrail. Otherwise state no change.

## QA Flows

N/A — this changes prompt text fed to the tech-lead CLI agent; there is no
browser-verifiable behavior. (The effect — the tech-lead refusing to edit a `✅`
ticket — is a model behavior, not a deterministic UI flow.)

## Changes

**Code** — `packages/api/src/claude-runner.ts`, prompt text only (no behavior/schema/route/UI):
- Tech-lead `modePrompt`: added a paragraph establishing the rule — tickets marked `✅`
  in `queue.txt` (or already implemented/committed) are DONE and immutable; check `✅`
  status before creating or editing any ticket; new work on a shipped feature = a NEW
  ticket. This is the authoritative ticket-discipline location.
- `DEV_FLOW_REMINDER`: appended `Never edit a ticket marked ✅ done — new work = new
  ticket.` so the rule survives long conversations (the preamble scrolls out of
  attention; the per-turn reminder is re-appended every turn).

**Testing** — Skipped, per the ticket's allowance. `claude-runner.ts` has no existing
unit test, and the three prompt constants (`DEV_FLOW_PREAMBLE`, `DEV_FLOW_REMINDER`, the
tech-lead `modePrompt`) are module-private — asserting on them would require exporting
internals purely for the test. That's disproportionate for a no-logic string change, and
standing up a new test for it is explicitly out of scope. `tsc --noEmit` passes clean.

**PRODUCT.md** — No change. This is an internal agent-prompt guardrail, not a user-facing
product behavior.

**PRODUCT_ZOOMED.md** — No change. Same reason.

**ENGINEERING.md** — No change. The tech-lead prompt isn't documented as a subsystem and
there's no natural one-line spot for the convention; adding a new section for a string
change is out of scope.

**ENGINEERING_ZOOMED.md** — No change. The doc references the prompt constants only to
describe the dev-server / attachment *injections* spliced around them (not the constants'
rule content), so there's no existing enumeration of tech-lead prompt rules where this
guardrail would belong.
