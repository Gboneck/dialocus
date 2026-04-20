#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
QUEUE_FILE="$REPO_ROOT/docs/tickets/queue.txt"
HANDOFF_FILE="$REPO_ROOT/docs/HANDOFF.md"
CLAUDE_MD="$REPO_ROOT/CLAUDE.md"
TICKETS_DIR="$REPO_ROOT/docs/tickets"
LOG_DIR="$REPO_ROOT/logs"

mkdir -p "$LOG_DIR"

LOCK_FILE="$LOG_DIR/.running"

# Defensive guard — the API creates the lockfile before spawning, so this
# is only reachable if the script is run directly outside the API.
if [ -f "$LOCK_FILE" ]; then
  echo "ERROR: run already in progress (delete logs/.running to force unlock)" >&2
  exit 1
fi

# API creates the lockfile before spawning; trap cleans it up on any exit
trap 'rm -f "$LOCK_FILE"' EXIT

# --- helpers ---

die() { echo "ERROR: $1" >&2; exit 1; }

ticket_id_from_filename() {
  # T-002-lease-upload.md -> T-002
  echo "$1" | grep -oE '^T-[0-9]+'
}

ticket_title_from_filename() {
  # T-002-lease-upload.md -> lease upload
  echo "$1" | sed 's/^T-[0-9]*-//; s/\.md$//; s/-/ /g'
}

next_ticket() {
  # Return first non-completed, non-comment, non-blank line from queue
  while IFS= read -r line; do
    # skip blank, comments, completed
    [[ -z "$line" ]] && continue
    [[ "$line" =~ ^# ]] && continue
    [[ "$line" =~ ^✅ ]] && continue
    [[ "$line" =~ ^❌ ]] && continue
    echo "$line"
    return 0
  done < "$QUEUE_FILE"
  return 1
}

trim_handoff() {
  # Return only the last 5 entries from HANDOFF.md (entries separated by ---)
  # If 5 or fewer entries, return the whole file
  local file="$1"
  [ -f "$file" ] || return 0

  local content
  content="$(cat "$file")"

  # Count entries by counting "## T-" headers
  local count
  count="$(echo "$content" | grep -c '^## T-' || true)"

  if [ "$count" -le 5 ]; then
    cat "$file"
    return 0
  fi

  # Find the byte offset of the 6th "## T-" header and take everything before it
  # We keep the first 5 entries (most recent, since they're prepended)
  local line_num
  line_num="$(echo "$content" | grep -n '^## T-' | sed -n '6p' | cut -d: -f1)"
  if [ -n "$line_num" ]; then
    echo "$content" | head -n "$((line_num - 1))"
  else
    cat "$file"
  fi
}

assemble_prompt() {
  local ticket_file="$1"
  local ticket_id
  ticket_id="$(ticket_id_from_filename "$(basename "$ticket_file")")"

  {
    # a. Project context
    cat "$CLAUDE_MD"
    echo ""
    echo ""

    # b. Previous work context (trimmed)
    if [ -f "$HANDOFF_FILE" ]; then
      echo "# Previous Work Context (HANDOFF.md)"
      echo ""
      trim_handoff "$HANDOFF_FILE"
      echo ""
      echo ""
    fi

    # c. The ticket
    cat "$ticket_file"
    echo ""
    echo ""

    # d. Standard footer
    cat <<FOOTER
## Required: When Finished
1. Ensure \`tsc --noEmit\` passes with zero errors
2. Prepend a handoff entry to \`docs/HANDOFF.md\` with this format:
   \`\`\`
   ## ${ticket_id}: [ticket title]
   **Date:** [current date]
   **Built:** [one paragraph summary]
   **Files changed:** [list of created/modified files]
   **Patterns/decisions:** [anything the next task should know]
   **Gotchas:** [incomplete work, known issues, tricky bits]
   ---
   \`\`\`
3. Run this command to signal completion:
   openclaw system event --text "Done: ${ticket_id} [brief summary]" --mode now

The ## QA Flows section in this ticket (if present) describes browser-verifiable user flows
that a separate QA agent will test after you finish. Do not write test files, test utilities,
or any test infrastructure based on this section. Your job is to implement the feature
described in ## Work. The QA agent handles verification.
FOOTER
  }
}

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

mark_complete() {
  local ticket_filename="$1"
  # Prepend ✅ to the matching line in queue.txt
  local tmp
  tmp="$(mktemp)"
  while IFS= read -r line; do
    if [ "$line" = "$ticket_filename" ]; then
      echo "✅ $line"
    else
      echo "$line"
    fi
  done < "$QUEUE_FILE" > "$tmp"
  mv "$tmp" "$QUEUE_FILE"
}

extract_qa_flows() {
  local ticket_file="$1"
  local in_section=false
  local content=""

  while IFS= read -r line; do
    if [ "$in_section" = false ]; then
      if echo "$line" | grep -q '^## QA Flows'; then
        in_section=true
      fi
      continue
    fi
    # Stop at the next ## heading
    if echo "$line" | grep -q '^## '; then
      break
    fi
    content="${content}${line}
"
  done < "$ticket_file"

  # Strip leading/trailing whitespace
  content="$(echo "$content" | sed '/^[[:space:]]*$/d')"

  # Return empty if not found or only "N/A"
  if [ -z "$content" ] || [ "$content" = "N/A" ]; then
    echo ""
    return 0
  fi

  echo "$content"
}

# --- run status helpers ---
# RUN_STEPS is a global array of JSON step objects, reset at start of each ticket run.

RUN_STEPS=()

run_status_reset() {
  RUN_STEPS=()
}

run_status_add_step() {
  local id="$1" label="$2" log_file="$3" status="$4"
  RUN_STEPS+=("{\"id\":\"${id}\",\"label\":\"${label}\",\"logFile\":\"${log_file}\",\"status\":\"${status}\"}")
}

run_status_set_last() {
  local new_status="$1"
  local last_idx=$(( ${#RUN_STEPS[@]} - 1 ))
  RUN_STEPS[$last_idx]=$(printf '%s' "${RUN_STEPS[$last_idx]}" | sed "s/\"status\":\"[^\"]*\"/\"status\":\"${new_status}\"/")
}

run_status_write() {
  local ticket_id="$1" phase="$2" iteration="$3"
  local steps_str="["
  local i
  for i in "${!RUN_STEPS[@]}"; do
    [ "$i" -gt 0 ] && steps_str+=","
    steps_str+="${RUN_STEPS[$i]}"
  done
  steps_str+="]"
  printf '{"phase":"%s","iteration":%d,"steps":%s}\n' "$phase" "$iteration" "$steps_str" > "$LOG_DIR/${ticket_id}-status.json"
}

check_server_running() {
  local fe_port
  fe_port=$(mongosh --quiet dialocus --eval \
    "db.projects.findOne({directory: '$REPO_ROOT'})?.fePort" 2>/dev/null || true)

  if [ -z "$fe_port" ] || [ "$fe_port" = "null" ] || [ "$fe_port" = "undefined" ]; then
    echo "Warning: could not determine fe_port from MongoDB — skipping QA phase"
    return 1
  fi

  if ! curl -sf --max-time 5 "http://localhost:$fe_port" > /dev/null 2>&1; then
    die "Dev server is not responding at http://localhost:$fe_port — start it before running tickets with QA flows"
  fi

  # Export for use by callers
  QA_APP_URL="http://localhost:$fe_port"
  echo "Dev server confirmed running at $QA_APP_URL"
  return 0
}

run_qa_agent() {
  local ticket_file="$1"
  local iteration="$2"
  local accumulated_failures_file="$3"
  local ticket_id
  ticket_id="$(ticket_id_from_filename "$(basename "$ticket_file")")"
  local qa_output_file="$LOG_DIR/${ticket_id}-testing-${iteration}.log"

  local qa_flows
  qa_flows="$(extract_qa_flows "$ticket_file")"

  local test_setup_content=""
  if [ -f "$REPO_ROOT/TEST_SETUP.md" ]; then
    test_setup_content="$(cat "$REPO_ROOT/TEST_SETUP.md")"
  fi

  local qa_prompt
  qa_prompt="$(cat <<QAPROMPT
You are a QA agent verifying a recent code change. Use the gstack browser tool to navigate
the application and verify the flows below. Do not fix any bugs — only report.

## Application Setup
${test_setup_content}

## QA Flows to Verify
${qa_flows}

## Instructions
1. Navigate to the application at ${QA_APP_URL}
2. Execute each QA flow exactly as described
3. For each flow: note whether it passed or failed and what you observed

## Required Output Format
Your response MUST begin with one of:
  RESULT: PASS
  RESULT: FAIL

If FAIL, list each failed flow and what you observed. Be specific — the coding agent
will use this to fix the issue.
QAPROMPT
)"

  claude --model sonnet --permission-mode bypassPermissions --print \
    "$qa_prompt" > "$qa_output_file" 2>&1

  if grep -q '^RESULT: PASS' "$qa_output_file"; then
    return 0
  fi

  # FAIL or unparseable
  local fail_reason
  if grep -q '^RESULT: FAIL' "$qa_output_file"; then
    fail_reason="$(cat "$qa_output_file")"
  else
    fail_reason="QA agent output was unparseable (no RESULT: PASS or RESULT: FAIL found).

$(cat "$qa_output_file")"
  fi

  cat >> "$accumulated_failures_file" <<FAILBLOCK

## QA Iteration ${iteration} — FAILED
${fail_reason}
---
FAILBLOCK

  return 1
}

assemble_retry_prompt() {
  local ticket_file="$1"
  local accumulated_failures_file="$2"

  # Start with the original prompt
  assemble_prompt "$ticket_file"

  # Append current git diff
  echo ""
  echo "---"
  echo ""
  echo "## Current State of Changes"
  echo ""
  echo "The following is the current git diff showing what has been implemented so far:"
  echo ""
  cd "$REPO_ROOT" && git diff

  # Append all accumulated failures
  echo ""
  echo "---"
  echo ""
  echo "## QA Test Failures"
  echo ""
  echo "The following QA test failures have occurred across all previous iterations."
  echo "Fix ALL of these issues — don't fix one and re-introduce another."
  echo ""
  cat "$accumulated_failures_file"

  # Final instruction
  echo ""
  echo "Your task: review the failures above and the current diff, then fix the implementation"
  echo "so all QA flows pass. Do not add test code. Update your handoff entry when done."
}

run_ticket() {
  local ticket_filename="$1"
  local ticket_file="$TICKETS_DIR/$ticket_filename"
  local ticket_id
  ticket_id="$(ticket_id_from_filename "$ticket_filename")"
  local ticket_title
  ticket_title="$(ticket_title_from_filename "$ticket_filename")"
  local log_file="$LOG_DIR/${ticket_id}.log"
  local prompt_file="/tmp/ticket-prompt-${ticket_id}.md"

  [ -f "$ticket_file" ] || die "Ticket file not found: $ticket_file"

  echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
  echo "Running: $ticket_id — $ticket_title"
  echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"

  # Assemble and write prompt
  assemble_prompt "$ticket_file" > "$prompt_file"
  echo "Prompt written to $prompt_file"

  # Snapshot handoff before run
  local handoff_before=""
  if [ -f "$HANDOFF_FILE" ]; then
    handoff_before="$(md5 -q "$HANDOFF_FILE" 2>/dev/null || md5sum "$HANDOFF_FILE" | cut -d' ' -f1)"
  fi

  # Initialize run status
  run_status_reset

  # Spawn first coding agent
  local coding_log="$LOG_DIR/${ticket_id}-coding-1.log"
  echo "Spawning Claude Code..."
  run_status_add_step "coding-1" "Coding 1" "${ticket_id}-coding-1.log" "running"
  run_status_write "$ticket_id" "coding" 1
  echo "[$(date '+%H:%M:%S')] Starting $ticket_id (Coding 1)" > "$coding_log"

  set +o pipefail
  cd "$REPO_ROOT" && claude --model sonnet --permission-mode bypassPermissions --output-format stream-json --verbose \
    -p "$(cat "$prompt_file")" 2>>"$coding_log" | \
    tee "$log_file" | \
    while IFS= read -r line; do
      tool_name=$(echo "$line" | grep -o '"tool_name":"[^"]*"' | head -1 | cut -d'"' -f4)
      if [ -n "$tool_name" ]; then
        tool_input=$(echo "$line" | grep -o '"input":{[^}]*}' | head -1 | sed 's/"input"://')
        echo "[$(date '+%H:%M:%S')] Tool: $tool_name $tool_input" >> "$coding_log"
      fi
      if echo "$line" | grep -q '"type":"result"'; then
        echo "[$(date '+%H:%M:%S')] Completed" >> "$coding_log"
      fi
    done
  local exit_code=${PIPESTATUS[0]}
  set -o pipefail

  if [ "$exit_code" -ne 0 ]; then
    echo "Claude Code exited with code $exit_code. See $log_file"
    run_status_set_last "failed"
    run_status_write "$ticket_id" "failed" 1
    die "Agent failed on $ticket_id"
  fi

  echo "Agent finished. Checking handoff..."

  # Check if handoff was updated
  local handoff_after=""
  if [ -f "$HANDOFF_FILE" ]; then
    handoff_after="$(md5 -q "$HANDOFF_FILE" 2>/dev/null || md5sum "$HANDOFF_FILE" | cut -d' ' -f1)"
  fi

  if [ "$handoff_before" = "$handoff_after" ]; then
    echo "Handoff not updated — running recovery..."
    cd "$REPO_ROOT" && claude --model sonnet --permission-mode bypassPermissions --print \
      "Read the git diff (run git diff) and write a handoff entry to docs/HANDOFF.md following this format:

## ${ticket_id}: ${ticket_title}
**Date:** $(date +%Y-%m-%d)
**Built:** [one paragraph summary of what the diff shows]
**Files changed:** [list files from the diff]
**Patterns/decisions:** [anything notable]
**Gotchas:** [any issues]
---

Prepend the entry to the top of docs/HANDOFF.md (create it if it doesn't exist)." \
      >> "$log_file" 2>&1 || echo "Warning: handoff recovery failed"
  fi

  # --- QA loop ---
  local qa_flows
  qa_flows="$(extract_qa_flows "$ticket_file")"

  if [ -z "$qa_flows" ]; then
    echo "No QA flows defined — skipping QA phase"
    run_status_set_last "done"
    run_status_write "$ticket_id" "done" 1
  else
    if ! [ -f "$REPO_ROOT/TEST_SETUP.md" ]; then
      echo "Warning: TEST_SETUP.md not found — skipping QA phase"
      run_status_set_last "done"
      run_status_write "$ticket_id" "done" 1
    elif ! check_server_running; then
      echo "Skipping QA phase (server check failed)"
      run_status_set_last "done"
      run_status_write "$ticket_id" "done" 1
    else
      local MAX_ITERATIONS=5
      local iteration=1
      local accumulated_failures_file="$LOG_DIR/${ticket_id}-test-failures.md"
      > "$accumulated_failures_file"

      # Coding-1 done; start testing-1
      run_status_set_last "done"
      run_status_add_step "testing-1" "Testing 1" "${ticket_id}-testing-1.log" "running"
      run_status_write "$ticket_id" "testing" 1

      while [ $iteration -le $MAX_ITERATIONS ]; do
        echo "QA iteration $iteration / $MAX_ITERATIONS..."

        if run_qa_agent "$ticket_file" "$iteration" "$accumulated_failures_file"; then
          echo "QA passed on iteration $iteration"
          run_status_set_last "done"
          run_status_write "$ticket_id" "done" "$iteration"
          break
        fi

        if [ $iteration -eq $MAX_ITERATIONS ]; then
          echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
          echo "FAILED: $ticket_id — QA did not pass after $MAX_ITERATIONS iterations"
          echo "Failure log: $accumulated_failures_file"
          echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
          run_status_set_last "failed"
          run_status_write "$ticket_id" "failed" "$iteration"
          mark_failed "$ticket_filename"
          exit 1
        fi

        local next_iter=$((iteration + 1))
        echo "QA failed. Running coding agent retry ($next_iter / $MAX_ITERATIONS)..."
        local retry_prompt_file="/tmp/ticket-retry-prompt-${ticket_id}-${iteration}.md"
        assemble_retry_prompt "$ticket_file" "$accumulated_failures_file" > "$retry_prompt_file"

        # testing-N failed; start coding-(N+1)
        run_status_set_last "failed"
        run_status_add_step "coding-${next_iter}" "Coding ${next_iter}" "${ticket_id}-coding-${next_iter}.log" "running"
        run_status_write "$ticket_id" "coding" "$next_iter"

        local retry_coding_log="$LOG_DIR/${ticket_id}-coding-${next_iter}.log"
        echo "[$(date '+%H:%M:%S')] Starting $ticket_id (Coding ${next_iter})" > "$retry_coding_log"
        set +o pipefail
        cd "$REPO_ROOT" && claude --model sonnet --permission-mode bypassPermissions \
          --output-format stream-json --verbose \
          -p "$(cat "$retry_prompt_file")" \
          2>>"$retry_coding_log" | tee -a "$log_file" | \
          while IFS= read -r line; do
            tool_name=$(echo "$line" | grep -o '"tool_name":"[^"]*"' | head -1 | cut -d'"' -f4)
            if [ -n "$tool_name" ]; then
              tool_input=$(echo "$line" | grep -o '"input":{[^}]*}' | head -1 | sed 's/"input"://')
              echo "[$(date '+%H:%M:%S')] Tool: $tool_name $tool_input" >> "$retry_coding_log"
            fi
            if echo "$line" | grep -q '"type":"result"'; then
              echo "[$(date '+%H:%M:%S')] Completed" >> "$retry_coding_log"
            fi
          done
        set -o pipefail

        # coding-(N+1) done; start testing-(N+1)
        run_status_set_last "done"
        run_status_add_step "testing-${next_iter}" "Testing ${next_iter}" "${ticket_id}-testing-${next_iter}.log" "running"
        run_status_write "$ticket_id" "testing" "$next_iter"

        iteration=$((iteration + 1))
      done
    fi
  fi

  # Commit (only reached if QA passed or no QA flows)
  echo "Committing..."
  cd "$REPO_ROOT" && git add -A && git commit -m "${ticket_id}: ${ticket_title}" || echo "Warning: nothing to commit"

  # Mark complete in queue
  mark_complete "$ticket_filename"
  echo "✅ $ticket_id complete"
  echo ""
}

# --- main ---

[ -f "$QUEUE_FILE" ] || die "Queue file not found: $QUEUE_FILE"

RUN_ALL=false
SPECIFIC_TICKET=""

while [ $# -gt 0 ]; do
  case "$1" in
    --all) RUN_ALL=true; shift ;;
    *) SPECIFIC_TICKET="$1"; shift ;;
  esac
done

if [ -n "$SPECIFIC_TICKET" ]; then
  run_ticket "$SPECIFIC_TICKET"
elif $RUN_ALL; then
  while ticket="$(next_ticket)"; do
    run_ticket "$ticket"
  done
  echo "All tickets complete."
else
  ticket="$(next_ticket)" || die "No remaining tickets in queue"
  run_ticket "$ticket"
fi
