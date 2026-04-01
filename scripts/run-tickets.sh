#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
QUEUE_FILE="$REPO_ROOT/docs/tickets/queue.txt"
HANDOFF_FILE="$REPO_ROOT/docs/HANDOFF.md"
CLAUDE_MD="$REPO_ROOT/CLAUDE.md"
TICKETS_DIR="$REPO_ROOT/docs/tickets"
LOG_DIR="$REPO_ROOT/logs"

mkdir -p "$LOG_DIR"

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
FOOTER
  }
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

  # Spawn Claude Code with streaming output for progress tracking
  local progress_file="$LOG_DIR/${ticket_id}-progress.log"
  echo "Spawning Claude Code..."
  echo "[$(date '+%H:%M:%S')] Starting $ticket_id" > "$progress_file"
  set +o pipefail
  cd "$REPO_ROOT" && claude --model sonnet --permission-mode bypassPermissions --output-format stream-json --verbose \
    -p "$(cat "$prompt_file")" 2>>"$progress_file" | \
    tee "$log_file" | \
    while IFS= read -r line; do
      # Extract tool use events and append to progress file
      tool_name=$(echo "$line" | grep -o '"tool_name":"[^"]*"' | head -1 | cut -d'"' -f4)
      if [ -n "$tool_name" ]; then
        tool_input=$(echo "$line" | grep -o '"input":{[^}]*}' | head -1 | sed 's/"input"://')
        echo "[$(date '+%H:%M:%S')] Tool: $tool_name $tool_input" >> "$progress_file"
      fi
      # Capture result event
      if echo "$line" | grep -q '"type":"result"'; then
        echo "[$(date '+%H:%M:%S')] Completed" >> "$progress_file"
      fi
    done
  local exit_code=${PIPESTATUS[0]}
  set -o pipefail

  if [ "$exit_code" -ne 0 ]; then
    echo "Claude Code exited with code $exit_code. See $log_file"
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

  # Commit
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
