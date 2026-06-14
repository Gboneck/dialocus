import { z } from 'zod'
import { run as defaultRun, isOnPath, safeJsonParse } from './cli.js'
import type { RunFn } from './cli.js'

/**
 * Read-only login-status checks for the four CLIs the bootstrap wizard drives.
 *
 * Interactive logins (`gcloud auth login`, `firebase login`, `gh auth login`,
 * `atlas auth login`) happen in the USER's terminal — never from the API. This
 * module only *reads* state so the wizard can gate itself and the user can
 * re-check after logging in. Each check is parsed by a pure function (split out
 * for unit tests) fed the CLI's stdout.
 */

// Per-CLI status. `account` is the active identity for display only (email /
// login / org) — absent when not authed or unparseable.
export type CliStatus = { installed: boolean; authed: boolean; account?: string }

export type AuthStatus = {
  gcloud: CliStatus
  firebase: CliStatus
  gh: CliStatus
  atlas: CliStatus
}

// --- Pure parsers: stdout (and exit) → active account, no I/O ---

// `gcloud auth list --format=json` → [{ account, status: 'ACTIVE' | '' }, ...]
export function parseGcloudAccount(stdout: string): string | undefined {
  const parsed = z
    .array(z.object({ account: z.string(), status: z.string().optional() }))
    .safeParse(safeJsonParse(stdout))
  if (!parsed.success) return undefined
  return parsed.data.find((entry) => entry.status === 'ACTIVE')?.account
}

// `firebase login:list --json`. The installed firebase-tools returns `result` as
// an ARRAY of accounts (`{ result: [{ user: { email } }, ...] }`); older versions
// used an OBJECT (`{ result: { user: { email }, allAccounts: [...] } }`). Shape
// varies across versions, so accept either and dig defensively for an email.
const accountWithEmail = z.object({ user: z.object({ email: z.string() }).partial() })
export function parseFirebaseAccount(stdout: string): string | undefined {
  const parsed = z
    .object({
      result: z
        .union([
          z.array(accountWithEmail),
          z.object({
            user: z.object({ email: z.string() }).partial().optional(),
            allAccounts: z.array(accountWithEmail).optional(),
          }),
        ])
        .optional(),
    })
    .safeParse(safeJsonParse(stdout))
  if (!parsed.success) return undefined
  const { result } = parsed.data
  if (Array.isArray(result)) return result[0]?.user?.email
  return result?.user?.email ?? result?.allAccounts?.[0]?.user?.email
}

// `gh auth status` prints "✓ Logged in to github.com account <login> (...)" to
// stdout (older gh: stderr). Authed is decided by exit code; this pulls the login.
export function parseGhLogin(output: string): string | undefined {
  return output.match(/account\s+(\S+)/)?.[1]
}

// `atlas auth whoami` prints "Logged in as <email>." — pull the identity token.
export function parseAtlasAccount(output: string): string | undefined {
  return output.match(/Logged in as\s+(\S+?)\.?\s*$/m)?.[1]
}

// --- Live checks: run the CLI, parse the result ---

async function checkGcloud({ run }: { run: RunFn }): Promise<CliStatus> {
  if (!(await isOnPath({ bin: 'gcloud', run }))) return { installed: false, authed: false }
  const result = await run({ cmd: 'gcloud', args: ['auth', 'list', '--format=json'] })
  const account = result.code === 0 ? parseGcloudAccount(result.stdout) : undefined
  return { installed: true, authed: account !== undefined, account }
}

async function checkFirebase({ run }: { run: RunFn }): Promise<CliStatus> {
  if (!(await isOnPath({ bin: 'firebase', run }))) return { installed: false, authed: false }
  const result = await run({ cmd: 'firebase', args: ['login:list', '--json'] })
  const account = result.code === 0 ? parseFirebaseAccount(result.stdout) : undefined
  return { installed: true, authed: account !== undefined, account }
}

async function checkGh({ run }: { run: RunFn }): Promise<CliStatus> {
  if (!(await isOnPath({ bin: 'gh', run }))) return { installed: false, authed: false }
  // gh auth status exits 0 only when authenticated; it prints the login to either
  // stream depending on version, so parse both.
  const result = await run({ cmd: 'gh', args: ['auth', 'status'] })
  const authed = result.code === 0
  const account = authed ? parseGhLogin(`${result.stdout}\n${result.stderr}`) : undefined
  return { installed: true, authed, account }
}

async function checkAtlas({ run }: { run: RunFn }): Promise<CliStatus> {
  if (!(await isOnPath({ bin: 'atlas', run }))) return { installed: false, authed: false }
  const result = await run({ cmd: 'atlas', args: ['auth', 'whoami'] })
  const authed = result.code === 0
  const account = authed ? parseAtlasAccount(`${result.stdout}\n${result.stderr}`) : undefined
  return { installed: true, authed, account }
}

// Probe all four CLIs. Checks are independent → run concurrently.
export async function checkAuthStatus({ run = defaultRun }: { run?: RunFn } = {}): Promise<AuthStatus> {
  const [gcloud, firebase, gh, atlas] = await Promise.all([
    checkGcloud({ run }),
    checkFirebase({ run }),
    checkGh({ run }),
    checkAtlas({ run }),
  ])
  return { gcloud, firebase, gh, atlas }
}
