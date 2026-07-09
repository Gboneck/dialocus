#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
QUEUE_FILE="$REPO_ROOT/docs/tickets/queue.txt"
HANDOFF_FILE="$REPO_ROOT/docs/HANDOFF.md"
CLAUDE_MD="$REPO_ROOT/CLAUDE.md"
TICKETS_DIR="$REPO_ROOT/docs/tickets"
LOG_DIR="$REPO_ROOT/logs"

# The model every `claude` agent in this script runs under (T-091). The API sets
# DIALOCUS_TICKET_MODEL from Project.ticketModel ?? GlobalConfig.ticketModel when it
# spawns the run; a per-ticket `Model:` marker overrides it (see ticket_model). A
# direct invocation (script run by hand) falls back to the prior hardcoded model.
TICKET_MODEL="${DIALOCUS_TICKET_MODEL:-claude-opus-4-8}"

# The reasoning effort those agents run at (T-102). Set by the API from
# Project.ticketEffort ?? GlobalConfig.ticketEffort; a per-ticket `Effort:` marker
# overrides it (see ticket_effort). The hardcoded fallback (direct manual
# invocation) must equal DEFAULT_EFFORT in packages/shared/src/models.ts.
TICKET_EFFORT="${DIALOCUS_TICKET_EFFORT:-xhigh}"

mkdir -p "$LOG_DIR"

# The coding-step live feed is rendered by a small Node stream formatter. run-tickets.sh is the
# only file distributed to managed projects (the API copies just this file before each run), so
# the formatter can't ship as a sibling — the script materializes it here at runtime. The body
# is a single-quoted heredoc so bash performs no interpolation on the JS ($, ${}, backticks).
FORMATTER="$LOG_DIR/format-stream.mjs"
cat > "$FORMATTER" <<'FORMATTER_EOF'
#!/usr/bin/env node
// Formats Claude stream-json (newline-delimited, one JSON object per line, on stdin)
// into a human-readable live feed appended to <stepLogPath>. Each meaningful event
// becomes one or more `[HH:MM:SS] …` lines. Malformed lines are skipped silently so
// the feed never stops flowing. A heartbeat fires after long idle gaps.
//
//   node format-stream.mjs <stepLogPath>

import fs from 'node:fs'
import readline from 'node:readline'

const stepLogPath = process.argv[2]
if (!stepLogPath) {
  process.stderr.write('format-stream: missing <stepLogPath>\n')
  process.exit(1)
}

const startedAt = Date.now()
let lastActivityAt = startedAt
let lastLabel = 'thinking'
// tool_use_id -> tool name, so a tool_result (which only carries the id) can be labeled.
const toolNameById = new Map()

function timestamp() {
  const d = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
}

function emit(text) {
  fs.appendFileSync(stepLogPath, `[${timestamp()}] ${text}\n`)
  lastActivityAt = Date.now()
}

function oneLine(text, max = 140) {
  const collapsed = String(text).replace(/\s+/g, ' ').trim()
  return collapsed.length > max ? collapsed.slice(0, max - 1) + '…' : collapsed
}

// Shorten a path to its trailing segments so the feed stays readable.
function shortPath(filePath) {
  const parts = String(filePath).split('/').filter(Boolean)
  return parts.length <= 2 ? String(filePath) : '…/' + parts.slice(-2).join('/')
}

// The most informative argument for a tool, derived from its parsed input object.
function keyArg(name, input) {
  if (!input || typeof input !== 'object') return ''
  switch (name) {
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'NotebookEdit':
      return input.file_path ? shortPath(input.file_path) : ''
    case 'Bash':
      return oneLine(input.command || input.description || '', 80)
    case 'Grep':
    case 'Glob':
      return [input.pattern, input.path ? `in ${shortPath(input.path)}` : '']
        .filter(Boolean)
        .join(' ')
    case 'Task':
    case 'Agent':
      return oneLine(input.description || input.prompt || '', 80)
    default: {
      const firstString = Object.values(input).find(
        (v) => typeof v === 'string' && v.length <= 100,
      )
      return firstString ? oneLine(firstString, 80) : ''
    }
  }
}

// tool_result content is either a string or an array of content blocks.
function resultText(content) {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map((block) => (typeof block === 'string' ? block : block?.text || ''))
      .join(' ')
  }
  return ''
}

function handleAssistant(message) {
  for (const block of message?.content || []) {
    if (block.type === 'tool_use') {
      if (block.id) toolNameById.set(block.id, block.name)
      lastLabel = block.name
      const arg = keyArg(block.name, block.input)
      emit(`🔧 ${block.name}${arg ? ' ' + arg : ''}`)
    } else if (block.type === 'text') {
      const text = oneLine(block.text)
      if (text) emit(`💬 ${text}`)
    } else if (block.type === 'thinking') {
      lastLabel = 'thinking'
      emit('💭 thinking…')
    }
  }
}

function handleUser(message) {
  for (const block of message?.content || []) {
    if (block.type !== 'tool_result') continue
    const name = toolNameById.get(block.tool_use_id) || 'tool'
    const summary = oneLine(resultText(block.content).replace(/<\/?tool_use_error>/g, ''))
    if (block.is_error) {
      emit(`✗ ${name} — ${summary || 'error'}`)
    } else {
      emit(`✓ ${name}${summary ? ' — ' + summary : ''}`)
    }
  }
}

function handleLine(line) {
  const trimmed = line.trim()
  if (!trimmed) return
  const event = JSON.parse(trimmed)
  switch (event.type) {
    case 'assistant':
      handleAssistant(event.message)
      break
    case 'user':
      handleUser(event.message)
      break
    case 'result': {
      const seconds = event.duration_ms ? Math.round(event.duration_ms / 1000) : null
      const parts = [
        seconds != null ? `${seconds}s` : null,
        event.num_turns != null ? `${event.num_turns} turns` : null,
      ].filter(Boolean)
      emit(`✓ Completed${parts.length ? ' (' + parts.join(', ') + ')' : ''}`)
      break
    }
    case 'system':
      if (event.subtype === 'init') emit(`▶ session started · ${event.model || 'agent'}`)
      break
    default:
      break // rate_limit_event, thinking_tokens, etc. — ignore
  }
}

// Heartbeat: if nothing has been written for ~30s, show the agent is still alive.
const heartbeat = setInterval(() => {
  if (Date.now() - lastActivityAt < 30_000) return
  const minutes = Math.floor((Date.now() - startedAt) / 60_000)
  emit(`⏱ still working… (${minutes}m elapsed, last: ${lastLabel})`)
}, 10_000)
heartbeat.unref?.()

const rl = readline.createInterface({ input: process.stdin })
rl.on('line', (line) => {
  try {
    handleLine(line)
  } catch {
    // Malformed or partial line — skip silently, keep the feed flowing.
  }
})
rl.on('close', () => clearInterval(heartbeat))
FORMATTER_EOF

LOCK_FILE="$LOG_DIR/.running"

# API creates the lockfile before spawning; trap cleans it up on any exit
trap 'rm -f "$LOCK_FILE"' EXIT

# --- helpers ---

die() { echo "ERROR: $1" >&2; exit 1; }

ticket_id_from_filename() {
  # T-002-lease-upload.md -> T-002; any other name -> basename without .md
  # (01-project-docs.md -> 01-project-docs). Must always emit a non-empty id and
  # must NEVER exit non-zero (set -e would abort the run at the assignment site).
  # Keep identical to ticketIdFromFilename() in packages/api/src/routes/server.ts.
  local name="$1" id
  id="$(echo "$name" | grep -oE '^T-[0-9]+' || true)"
  if [ -n "$id" ]; then
    echo "$id"
  else
    echo "${name%.md}"
  fi
}

ticket_effort() {
  # The effort a ticket's agents run at: the level from the first line in the
  # ticket file exactly matching `Effort: <level>` at column 0, else $TICKET_EFFORT.
  # Must always emit a level and must NEVER exit non-zero (set -e would abort the
  # run at the assignment site). Keep the marker pattern identical to
  # parseTicketEffort() in packages/api/src/routes/server.ts.
  local ticket_file="$1" marker
  marker="$(grep -m1 -E '^Effort: (low|medium|high|xhigh|max)$' "$ticket_file" 2>/dev/null || true)"
  if [ -n "$marker" ]; then
    echo "${marker#Effort: }"
    return 0
  fi
  # A marker-shaped line with an invalid level (e.g. a typo) must leave a trace
  # rather than silently running at the fallback.
  if grep -q -E '^Effort:' "$ticket_file" 2>/dev/null; then
    echo "Warning: invalid Effort marker in $(basename "$ticket_file") — using $TICKET_EFFORT" >&2
  fi
  echo "$TICKET_EFFORT"
}

ticket_model() {
  # The model a ticket's agents run under: the id from the first line in the ticket
  # file exactly matching `Model: <id>` at column 0, else $TICKET_MODEL. Any
  # whitespace-free token is accepted — model ids can't be enumerated like effort
  # levels, so a well-formed but nonexistent id fails at spawn instead of here.
  # Must always emit an id and must NEVER exit non-zero (set -e would abort the run
  # at the assignment site). Keep the marker pattern identical to parseTicketModel()
  # in packages/api/src/routes/server.ts.
  local ticket_file="$1" marker
  marker="$(grep -m1 -E '^Model: [^[:space:]]+$' "$ticket_file" 2>/dev/null || true)"
  if [ -n "$marker" ]; then
    echo "${marker#Model: }"
    return 0
  fi
  # A marker-shaped line that isn't the full shape (e.g. spaces in the value) must
  # leave a trace rather than silently running on the fallback.
  if grep -q -E '^Model:' "$ticket_file" 2>/dev/null; then
    echo "Warning: invalid Model marker in $(basename "$ticket_file") — using $TICKET_MODEL" >&2
  fi
  echo "$TICKET_MODEL"
}

ticket_title_from_filename() {
  # T-002-lease-upload.md -> lease upload; 01-project-docs.md -> project docs
  echo "$1" | sed -E 's/^T-[0-9]+-//; s/^[0-9]+-//; s/\.md$//; s/-/ /g'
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
  # Return only the most recent entry from HANDOFF.md
  # If only one entry exists, return the whole file
  local file="$1"
  [ -f "$file" ] || return 0

  # Count entries by counting "## T-" headers
  local count
  count="$(grep -c '^## T-' "$file" || true)"

  if [ "$count" -le 1 ]; then
    cat "$file"
    return 0
  fi

  # Find line number of the 2nd "## T-" header and take everything before it
  # We keep the first entry (most recent, since they're prepended)
  local line_num
  line_num="$(grep -n '^## T-' "$file" | sed -n '2p' | cut -d: -f1)"
  if [ -n "$line_num" ]; then
    head -n "$((line_num - 1))" "$file"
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
  # Post-T-070 a project record is keyed by `slug` (the folder name under the
  # host's projectsRoot), not the absolute `directory` (now legacy). The slug
  # equals basename(REPO_ROOT) for any resolved checkout; match on it, falling
  # back to the legacy `directory` field for records not yet backfilled.
  local repo_slug
  repo_slug="$(basename "$REPO_ROOT")"
  fe_port=$(mongosh --quiet dialocus --eval \
    "db.projects.findOne({\$or: [{slug: '$repo_slug'}, {directory: '$REPO_ROOT'}]})?.fePort" 2>/dev/null || true)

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

  claude --model "$CURRENT_TICKET_MODEL" --effort "$CURRENT_TICKET_EFFORT" --permission-mode bypassPermissions --disallowedTools AskUserQuestion --print \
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

  # Resolved once per ticket (so --all gives each ticket its own model + effort).
  # Script-level, not local: run_qa_agent reads them the same way it reads QA_APP_URL.
  CURRENT_TICKET_EFFORT="$(ticket_effort "$ticket_file")"
  CURRENT_TICKET_MODEL="$(ticket_model "$ticket_file")"

  echo "━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━"
  echo "Running: $ticket_id — $ticket_title (model: $CURRENT_TICKET_MODEL, effort: $CURRENT_TICKET_EFFORT)"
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
  cd "$REPO_ROOT" && claude --model "$CURRENT_TICKET_MODEL" --effort "$CURRENT_TICKET_EFFORT" --permission-mode bypassPermissions --disallowedTools AskUserQuestion --output-format stream-json --verbose \
    -p "$(cat "$prompt_file")" 2>>"$coding_log" | \
    tee "$log_file" | \
    node "$FORMATTER" "$coding_log"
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
    cd "$REPO_ROOT" && claude --model "$CURRENT_TICKET_MODEL" --effort "$CURRENT_TICKET_EFFORT" --permission-mode bypassPermissions --disallowedTools AskUserQuestion --print \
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
        cd "$REPO_ROOT" && claude --model "$CURRENT_TICKET_MODEL" --effort "$CURRENT_TICKET_EFFORT" --permission-mode bypassPermissions --disallowedTools AskUserQuestion \
          --output-format stream-json --verbose \
          -p "$(cat "$retry_prompt_file")" \
          2>>"$retry_coding_log" | tee -a "$log_file" | \
          node "$FORMATTER" "$retry_coding_log"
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
