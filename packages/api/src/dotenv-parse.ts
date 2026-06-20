/**
 * The one `.env` parser shared across the app. A `.env` file is `KEY=value` lines;
 * blanks and `#` comments are ignored and the split is on the FIRST `=` so values
 * may themselves contain `=`. Both the Secrets import route (`routes/secrets.ts`)
 * and the local-env capture script (`env-capture.ts`) read files through this so
 * they can't drift apart.
 */
export function parseDotEnv(content: string): Record<string, string> {
  const parsed: Record<string, string> = {}
  for (const line of content.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue
    const eq = trimmed.indexOf('=')
    if (eq === -1) continue
    parsed[trimmed.slice(0, eq).trim()] = trimmed.slice(eq + 1)
  }
  return parsed
}
