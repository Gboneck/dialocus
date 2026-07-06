// One source of truth for the model list every spawn uses. The `--model` flag on
// the `claude` CLI accepts either an alias (`opus`/`sonnet`/`haiku`, resolving to
// the latest of that tier) or a full id (`claude-opus-4-8`, pinning a version).
// There is no way to enumerate models from the CLI, so the UI is a free-text
// combobox seeded with these suggestions — any string is accepted.

// Must equal the previously-hardcoded spawn model so behavior is unchanged until
// someone edits a setting.
export const DEFAULT_MODEL = 'claude-opus-4-8'

// Suggestions only — the field accepts any free-text string. Keep short and current.
export const MODEL_SUGGESTIONS = [
  'claude-opus-4-8',
  'claude-sonnet-5',
  'claude-haiku-4-5-20251001',
  'opus',
  'sonnet',
  'haiku',
] as const
