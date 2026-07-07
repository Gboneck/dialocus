// One source of truth for the model every spawn uses. The `--model` flag on the
// `claude` CLI accepts either an alias (`opus`/`sonnet`/`haiku`, resolving to the
// latest of that tier) or a full id (`claude-opus-4-8`, pinning a version). The
// picker asks Claude for the live model list when its dialog opens; these values
// are used only as the fallback the `GET /api/models` route returns when that
// probe fails (model taken down, offline, malformed output) — a safety net, not
// the primary source. The picker field itself accepts any free-text string.

// Must equal the previously-hardcoded spawn model so behavior is unchanged until
// someone edits a setting.
export const DEFAULT_MODEL = 'claude-opus-4-8'

// Fallback list only — returned by `GET /api/models` when the live probe fails.
// Keep short and current so a probe failure still offers sensible picks.
export const MODEL_SUGGESTIONS = [
  'claude-opus-4-8',
  'claude-sonnet-5',
  'claude-fable-5',
  'claude-haiku-4-5-20251001',
  'opus',
  'sonnet',
  'haiku',
] as const
