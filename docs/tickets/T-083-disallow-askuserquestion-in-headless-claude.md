# T-083: Disallow AskUserQuestion in all headless Claude invocations

## Goal

Every `claude` process we spawn runs headless (`-p` / `--print`) with a single
prompt and no streaming-input channel, so the built-in `AskUserQuestion` tool is
**unanswerable**: when an agent calls it, the turn stalls (or resolves to nothing)
instead of producing usable output. This bites both the chat agent and the ticket
runner.

`--allowedTools` does NOT prevent this — it is a *permission allowlist* (what runs
without prompting), not the tool roster. Built-in tools like `AskUserQuestion`
remain available, and `--permission-mode bypassPermissions` makes them runnable.
The only reliable fix is to explicitly disallow the tool.

This ticket:
1. Adds `--disallowedTools AskUserQuestion` to **every** `claude` spawn across the
   API and the ticket runner, so the tool can never be called.
2. Adds a prompt instruction **for the chat agent only** telling it that asking the
   user questions is welcome, but the question must be surfaced as a normal text
   response — not via a tool call. (The user's next chat message is the answer; the
   session continues via `--resume`.)

## Work

### 1. `packages/api/src/claude-runner.ts` — disallow the tool at all four spawn sites

Add `'--disallowedTools', 'AskUserQuestion'` to the args array in each of these
arg builders. Place it adjacent to the existing `--allowedTools` / `--permission-mode`
flags so the tool policy reads as one block:

- `buildClaudeArgs` — the chat agent (currently sets `--allowedTools` at line ~80).
- `summarizeMessages` — args array at line ~332.
- `generateProposals` — args array at line ~501.
- `draftTicketFromProposal` — args array at line ~546.

### 2. `packages/api/src/claude-runner.ts` — chat-agent prompt note

Add a single new module-level constant (e.g. `NON_INTERACTIVE_NOTE`) and append it
to the assembled `fullPrompt` inside `buildClaudeArgs` (alongside `DEV_FLOW_REMINDER`).
This applies to the chat agent in **both** modes (tech-lead and product-design), so it
belongs in the shared `fullPrompt`, not in the mode-specific `modePrompt`.

The note must communicate, in clear prose:
- This turn runs non-interactively; there is no way to answer a mid-turn tool prompt,
  so you must not attempt to call any tool that asks the user a question.
- Asking the user questions is encouraged when you genuinely need a decision
  (especially before writing a ticket) — but ask them as plain text in your reply.
- The user's next message is their answer; the conversation continues normally.

Do NOT add this prompt note to `summarizeMessages`, `generateProposals`, or
`draftTicketFromProposal` — those are one-shot utilities that should never ask
anything; disabling the tool is sufficient for them.

### 3. `scripts/run-tickets.sh` — disallow the tool at all four invocations

Add `--disallowedTools AskUserQuestion` to each `claude` command:

- Coding agent — line ~557.
- Coding retry — line ~658.
- QA agent — line ~459.
- Handoff recovery — line ~581.

Keep it next to the existing `--permission-mode bypassPermissions` flag on each line.
No prompt-note changes here — these agents have no human in the loop; removing the
tool is the whole fix.

### Notes / gotchas

- `run-tickets.sh` is the file copied to managed projects before each run (see the
  header comment at the top of the script). This ticket only edits this repo's copy;
  syncing the change to other projects is out of scope (that has historically been
  its own ticket, cf. the `sync-run-tickets-*` tickets).
- `--disallowedTools` works with both `--print` and `--output-format stream-json`
  invocations; apply it uniformly regardless of output format.
- Do not touch `--allowedTools` lists — leave them exactly as they are. The fix is
  purely additive.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

Update these files when your ticket changes how something works — a state machine, a business rule, data shape, or a non-obvious constraint. The test: would someone reading the docs now have an accurate mental model of what you just built? If not, fix it.

Likely relevant: if ENGINEERING.md / ENGINEERING_ZOOMED.md describe how Claude
agents are invoked (chat runner flags, ticket runner flags), add the non-obvious
constraint that all headless invocations disallow `AskUserQuestion` and that the
chat agent surfaces questions as text. If those docs don't cover agent invocation
flags, say so and skip.

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement.
     Do not write test files, test utilities, or test infrastructure based on this section.
     These flows will be verified by a separate gstack QA agent after your implementation is complete. -->

- In a tech-lead chat thread, send a deliberately underspecified request (e.g.
  "add a setting" with no detail). The agent should reply with clarifying questions
  as a normal streamed chat message, and the turn should complete cleanly — no hang,
  no stalled/empty turn. (Previously such ambiguity could trigger an unanswerable
  `AskUserQuestion` tool call that stalled the turn.)

## Changes

**Code:**
- `packages/api/src/claude-runner.ts` — added `--disallowedTools AskUserQuestion`
  to all four arg builders (`buildClaudeArgs`, `summarizeMessages`,
  `generateProposals`, `draftTicketFromProposal`), placed adjacent to the existing
  `--allowedTools`/`--permission-mode` flags. `--allowedTools` lists are untouched.
  Added a module-level `NON_INTERACTIVE_NOTE` constant appended to the chat agent's
  `fullPrompt` (alongside `DEV_FLOW_REMINDER`, so it applies in both tech-lead and
  product-design modes). The note tells the agent the turn is non-interactive,
  it must not call any tool that asks the user a question, but clarifying questions
  as plain text are welcome (the user's next message is the answer). The note is NOT
  added to the three one-shot utilities — disabling the tool is sufficient for them.
- `scripts/run-tickets.sh` — added `--disallowedTools AskUserQuestion` to all four
  `claude` invocations (coding agent, coding retry, QA agent, handoff recovery),
  next to each line's `--permission-mode bypassPermissions`. No prompt-note changes
  (no human in the loop). Per the ticket, syncing this to managed projects is out of
  scope (a future sync-run-tickets-* ticket).

**Docs:**
- `ENGINEERING.md` — added a "Non-interactive agents (T-083)" bullet under Key
  Subsystems (the docs do describe agent invocation, so the constraint was added).
- `ENGINEERING_ZOOMED.md` — added the flag to the chat-flow spawn list (step 3) and
  a new "Non-Interactive Constraint (T-083)" subsection after the Modes table
  explaining why `--allowedTools` doesn't block built-ins, that all eight spawn
  sites disallow the tool, and that only the chat agent gets the prompt note.
- `PRODUCT_ZOOMED.md` — added a note under Thread Modes that clarifying questions
  arrive as plain chat (never an interactive prompt), so the dialogue-first
  workflow doesn't stall on ambiguity.
- `PRODUCT.md` — intentionally skipped: this is a behavior-reliability fix, not a
  new product workflow/feature; the user-visible behavior (agent asks questions in
  chat) was already the intended behavior, now made reliable.
