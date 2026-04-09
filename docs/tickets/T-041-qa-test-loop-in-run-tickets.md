# T-041: QA test loop in run-tickets.sh

## Goal

After a coding agent completes its work, automatically verify the result using a gstack browser agent that executes the `## QA Flows` from the ticket. If tests fail, retry the coding agent with accumulated failure context. Repeat up to 5 times. Commit only after tests pass. This closes the feedback loop between implementation and verification without human intervention.

## Work

All changes are to `scripts/run-tickets.sh` unless otherwise noted.

---

### 1. Update the `assemble_prompt` footer

The current footer instructs the coding agent on handoff and signaling. Append one additional paragraph **after** the existing footer text (do not restructure the existing footer):

```
The ## QA Flows section in this ticket (if present) describes browser-verifiable user flows
that a separate QA agent will test after you finish. Do not write test files, test utilities,
or any test infrastructure based on this section. Your job is to implement the feature
described in ## Work. The QA agent handles verification.
```

This is appended text — no section stripping, no template modification.

---

### 2. Add `check_server_running` function

Before running the QA phase, verify the dev server is up by looking up `fePort` from the project record in MongoDB.

```bash
fe_port=$(mongosh --quiet dialocus --eval \
  "db.projects.findOne({directory: '$REPO_ROOT'})?.fePort" 2>/dev/null)
```

- If `mongosh` is unavailable or returns no port: print a warning and skip the QA phase entirely (don't fail)
- If port found: `curl -sf --max-time 5 "http://localhost:$fe_port" > /dev/null 2>&1`
- If curl fails: print a clear error message and `die` — the script must not run QA against a dead server

The QA agent prompt should also receive the resolved URL (`http://localhost:$fe_port`) so it knows where to navigate.

---

### 3. Add `extract_qa_flows` function

Extract the `## QA Flows` section from a ticket file.

- Read the ticket file
- Find content between `## QA Flows` and the next `## ` heading (or EOF)
- Strip leading/trailing whitespace
- Return empty string if section not found or contains only "N/A"

---

### 4. Add `run_qa_agent` function

Runs the gstack QA agent and returns pass/fail.

Signature: `run_qa_agent <ticket_file> <iteration> <accumulated_failures_file>`

**Builds the QA agent prompt:**
```
You are a QA agent verifying a recent code change. Use the gstack browser tool to navigate
the application and verify the flows below. Do not fix any bugs — only report.

## Application Setup
<contents of $REPO_ROOT/TEST_SETUP.md>

## QA Flows to Verify
<extracted QA flows from ticket>

## Instructions
1. Navigate to the application at <resolved fe_port URL>
2. Execute each QA flow exactly as described
3. For each flow: note whether it passed or failed and what you observed

## Required Output Format
Your response MUST begin with one of:
  RESULT: PASS
  RESULT: FAIL

If FAIL, list each failed flow and what you observed. Be specific — the coding agent
will use this to fix the issue.
```

**Invocation:**
```bash
claude --model sonnet --permission-mode bypassPermissions --print \
  "$qa_prompt" > "$qa_output_file" 2>&1
```

**Parsing:** grep the output file for `^RESULT: PASS` or `^RESULT: FAIL`. If neither is found, treat as FAIL with a note that output was unparseable.

**Appends to accumulated failures file:**
```
## QA Iteration <N> — FAILED
<full contents of qa_output_file>
---
```

Returns exit code 0 for PASS, 1 for FAIL.

---

### 5. Add `assemble_retry_prompt` function

Builds the coding agent prompt for retry iterations (iteration 2+).

Signature: `assemble_retry_prompt <ticket_file> <accumulated_failures_file>`

Structure:
1. Original `assemble_prompt` output (full ticket + CLAUDE.md + HANDOFF context + footer)
2. Append separator and current git diff:
```

---

## Current State of Changes

The following is the current git diff showing what has been implemented so far:

<git diff output>
```
3. Append all accumulated failures:
```

---

## QA Test Failures

The following QA test failures have occurred across all previous iterations.
Fix ALL of these issues — don't fix one and re-introduce another.

<contents of accumulated_failures_file>
```
4. Append instruction:
```

Your task: review the failures above and the current diff, then fix the implementation
so all QA flows pass. Do not add test code. Update your handoff entry when done.
```

---

### 6. Update `run_ticket` to include the QA loop

Insert the QA loop **after** the coding agent completes and **before** the commit step. Replace the current single-shot coding agent call with the following loop:

```
MAX_ITERATIONS=5
iteration=1
accumulated_failures_file="$LOG_DIR/${ticket_id}-test-failures.md"
> "$accumulated_failures_file"  # clear/create

# --- First coding agent run (existing logic, unchanged) ---
[existing claude invocation + handoff check + recovery]

# --- QA loop ---
qa_flows=$(extract_qa_flows "$ticket_file")

if [ -z "$qa_flows" ]; then
  echo "No QA flows defined — skipping QA phase"
  # proceed to commit
else
  check_server_running  # dies if server is down

  while [ $iteration -le $MAX_ITERATIONS ]; do
    echo "QA iteration $iteration / $MAX_ITERATIONS..."

    if run_qa_agent "$ticket_file" "$iteration" "$accumulated_failures_file"; then
      echo "QA passed on iteration $iteration"
      break
    fi

    if [ $iteration -eq $MAX_ITERATIONS ]; then
      echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
      echo "FAILED: $ticket_id — QA did not pass after $MAX_ITERATIONS iterations"
      echo "Failure log: $accumulated_failures_file"
      echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
      mark_failed "$ticket_filename"
      exit 1
    fi

    echo "QA failed. Running coding agent retry ($((iteration + 1)) / $MAX_ITERATIONS)..."
    retry_prompt=$(assemble_retry_prompt "$ticket_file" "$accumulated_failures_file")
    retry_prompt_file="/tmp/ticket-retry-prompt-${ticket_id}-${iteration}.md"
    echo "$retry_prompt" > "$retry_prompt_file"

    claude --model sonnet --permission-mode bypassPermissions \
      --output-format stream-json --verbose \
      -p "$(cat "$retry_prompt_file")" \
      2>>"$progress_file" | tee -a "$log_file" | [same progress parsing as initial run]

    iteration=$((iteration + 1))
  done
fi

# --- Commit (only reached if QA passed or no QA flows) ---
[existing commit logic]
```

---

### 7. Add `mark_failed` function

Similar to `mark_complete` but prefixes with `❌` instead of `✅`.

```bash
mark_failed() {
  local ticket_filename="$1"
  local tmp
  tmp="$(mktemp)"
  while IFS= read -r line; do
    if [ "$line" = "$ticket_filename" ]; then
      echo "❌ $line"
    else
      echo "$line"
    fi
  done < "$QUEUE_FILE" > "$tmp"
  mv "$tmp" "$QUEUE_FILE"
}
```

---

## Constraints and edge cases

- **No QA flows → no QA.** If `## QA Flows` is absent or "N/A", skip the entire QA phase and commit normally. Never block a ticket on missing test flows.
- **No TEST_SETUP.md → skip QA with warning.** Don't die, just warn and proceed.
- **Server not running → die.** Clear error message telling the user to start the dev server.
- **Accumulated failures accumulate.** Every iteration's full QA output is appended to the failures file. The retry prompt always includes all previous failures, not just the latest.
- **Commit only after QA pass.** The `git add -A && git commit` stays after the QA loop, unreachable on failure.
- **Log files:** QA agent output goes to `$LOG_DIR/${ticket_id}-qa-N.log` (one per iteration). The accumulated failures summary goes to `$LOG_DIR/${ticket_id}-test-failures.md`.
- **Exit behavior on failure:** `exit 1` after marking ❌. Do not continue to the next ticket.

---

## Doc Changes

**ENGINEERING.md** — add a note to the Key Subsystems section: "QA Loop — after each coding agent run, a gstack browser agent verifies `## QA Flows` from the ticket; retries up to 5 times before failing the ticket."

**ENGINEERING_ZOOMED.md** — document the QA loop mechanics: prompt structure, accumulated failures, server check via `fePort` from MongoDB project record, pass/fail parsing, retry prompt assembly.

**PRODUCT.md** — no change needed.

**PRODUCT_ZOOMED.md** — no change needed.

## Changes

- `scripts/run-tickets.sh` — all changes:
  - `assemble_prompt` footer: appended QA agent paragraph instructing coding agent not to write test infrastructure
  - `next_ticket`: added skip for `❌`-prefixed lines
  - Added `mark_failed` function (mirrors `mark_complete` with ❌ prefix)
  - Added `extract_qa_flows` function (reads `## QA Flows` section, returns empty string if absent/N/A)
  - Added `check_server_running` function (looks up `fePort` from MongoDB, curl-checks the URL, sets `QA_APP_URL`)
  - Added `run_qa_agent` function (builds QA prompt from TEST_SETUP.md + QA flows, runs Claude with `--print`, parses RESULT: PASS/FAIL, appends failures to accumulated log)
  - Added `assemble_retry_prompt` function (original prompt + git diff + all accumulated failures)
  - `run_ticket`: inserted QA loop after handoff check and before commit — skips if no QA flows, warns if no TEST_SETUP.md, dies if server unreachable, retries up to 5 times with accumulated failures, marks ❌ and exits on exhaustion
- `ENGINEERING.md` — added QA Loop to Key Subsystems
- `ENGINEERING_ZOOMED.md` — added full QA Loop section documenting server check, extract_qa_flows, run_qa_agent, assemble_retry_prompt, loop mechanics, and mark_failed
