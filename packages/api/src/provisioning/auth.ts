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
// login / org) — absent when not authed or unparseable. `accounts` is EVERY
// logged-in identity (for atlas: every profile name) so the wizard can offer a
// per-project identity choice (T-097); empty when not installed/authed.
export type CliStatus = { installed: boolean; authed: boolean; account?: string; accounts: string[] }

// One logged-in gh account with its token's scopes. The bootstrap pushes over
// the account's OAuth token, so scope gating is PER ACCOUNT (T-097) — one login
// may carry `workflow` while another doesn't.
export type GhAccount = { login: string; active: boolean; scopes: string[]; hasWorkflowScope: boolean }

// gh additionally reports the token's OAuth scopes: the bootstrap pushes a
// GitHub Actions workflow over the gh OAuth token (HTTPS, see T-064), which
// GitHub rejects unless the token carries `workflow` (and `repo` to create the
// repo). The wizard gates on these. Top-level `scopes`/`hasWorkflowScope`
// reflect the ACTIVE account (backward compatible); `accountDetails` carries
// every account's scopes for the per-account pickers (T-097).
export type GhStatus = CliStatus & { scopes?: string[]; hasWorkflowScope?: boolean; accountDetails: GhAccount[] }

export type AuthStatus = {
  gcloud: CliStatus
  firebase: CliStatus
  gh: GhStatus
  atlas: CliStatus
}

// --- Pure parsers: stdout (and exit) → active account, no I/O ---

// `gcloud auth list --format=json` → [{ account, status: 'ACTIVE' | '' }, ...].
// Every logged-in account, plus which one is globally active.
export function parseGcloudAccounts(stdout: string): { accounts: string[]; active?: string } {
  const parsed = z
    .array(z.object({ account: z.string(), status: z.string().optional() }))
    .safeParse(safeJsonParse(stdout))
  if (!parsed.success) return { accounts: [] }
  return {
    accounts: parsed.data.map((entry) => entry.account),
    active: parsed.data.find((entry) => entry.status === 'ACTIVE')?.account,
  }
}

export function parseGcloudAccount(stdout: string): string | undefined {
  return parseGcloudAccounts(stdout).active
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

// Every logged-in firebase account's email, from either output shape. In the
// legacy object shape `allAccounts` is the full list when present; otherwise the
// single `user` is all we know about.
export function parseFirebaseAccounts(stdout: string): string[] {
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
  if (!parsed.success) return []
  const { result } = parsed.data
  const entries = Array.isArray(result) ? result : result?.allAccounts ?? (result?.user ? [{ user: result.user }] : [])
  return entries.map((entry) => entry.user?.email).filter((email): email is string => email !== undefined)
}

// `gh auth status` prints "✓ Logged in to github.com account <login> (...)" to
// stdout (older gh: stderr). Authed is decided by exit code; this pulls the login.
export function parseGhLogin(output: string): string | undefined {
  return output.match(/account\s+(\S+)/)?.[1]
}

// `gh auth status` lists the token's scopes on a line like
// `- Token scopes: 'admin:public_key', 'gist', 'read:org', 'repo'`. Pull the
// quoted scope names into a list — empty when the line is absent or carries no
// scopes. Used to gate the bootstrap on the `workflow` scope.
export function parseGhScopes(output: string): string[] {
  const line = output.match(/Token scopes:\s*(.*)/)?.[1]
  if (!line) return []
  return [...line.matchAll(/'([^']+)'/g)].map((match) => match[1])
}

// `gh auth status` prints one block per logged-in account:
//   ✓ Logged in to github.com account <login> (keyring)
//   - Active account: true
//   - Token scopes: 'repo', 'workflow'
// The `- ...` lines belong to the "Logged in" line above them, so accumulate
// onto the most recent account. Scope gating is per account (T-097).
export function parseGhAccounts(output: string): GhAccount[] {
  const accounts: GhAccount[] = []
  for (const line of output.split('\n')) {
    const login = line.match(/Logged in to \S+ account\s+(\S+)/)?.[1]
    if (login) {
      accounts.push({ login, active: false, scopes: [], hasWorkflowScope: false })
      continue
    }
    const current = accounts[accounts.length - 1]
    if (!current) continue
    if (/Active account:\s*true/.test(line)) current.active = true
    if (/Token scopes:/.test(line)) {
      current.scopes = parseGhScopes(line)
      current.hasWorkflowScope = current.scopes.includes('workflow')
    }
  }
  return accounts
}

// `atlas auth whoami` prints "Logged in as <email>." — pull the identity token.
export function parseAtlasAccount(output: string): string | undefined {
  return output.match(/Logged in as\s+(\S+?)\.?\s*$/m)?.[1]
}

// `atlas config ls` prints the profile names — as a JSON array of strings when
// the output format is json (we pass `--output json`, and a profile can set
// `output = 'json'` as its default anyway), or as a "PROFILE NAME" header line
// followed by one name per line in plaintext. Accept both.
export function parseAtlasProfiles(stdout: string): string[] {
  const parsed = z.array(z.string()).safeParse(safeJsonParse(stdout))
  if (parsed.success) return parsed.data
  return stdout
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '' && !/^PROFILE\b/i.test(line))
}

// --- Live checks: run the CLI, parse the result ---

async function checkGcloud({ run }: { run: RunFn }): Promise<CliStatus> {
  if (!(await isOnPath({ bin: 'gcloud', run }))) return { installed: false, authed: false, accounts: [] }
  const result = await run({ cmd: 'gcloud', args: ['auth', 'list', '--format=json'] })
  const { accounts, active } = result.code === 0 ? parseGcloudAccounts(result.stdout) : { accounts: [], active: undefined }
  return { installed: true, authed: active !== undefined, account: active, accounts }
}

async function checkFirebase({ run }: { run: RunFn }): Promise<CliStatus> {
  if (!(await isOnPath({ bin: 'firebase', run }))) return { installed: false, authed: false, accounts: [] }
  const result = await run({ cmd: 'firebase', args: ['login:list', '--json'] })
  const account = result.code === 0 ? parseFirebaseAccount(result.stdout) : undefined
  const accounts = result.code === 0 ? parseFirebaseAccounts(result.stdout) : []
  return { installed: true, authed: account !== undefined, account, accounts }
}

async function checkGh({ run }: { run: RunFn }): Promise<GhStatus> {
  if (!(await isOnPath({ bin: 'gh', run }))) return { installed: false, authed: false, accounts: [], accountDetails: [] }
  // gh auth status exits 0 only when authenticated; it prints the logins and the
  // token scopes to either stream depending on version, so parse both.
  const result = await run({ cmd: 'gh', args: ['auth', 'status'] })
  const authed = result.code === 0
  const combined = `${result.stdout}\n${result.stderr}`
  const accountDetails = authed ? parseGhAccounts(combined) : []
  // Top-level account/scopes reflect the ACTIVE account (backward compatible).
  const active = accountDetails.find((a) => a.active) ?? accountDetails[0]
  return {
    installed: true,
    authed,
    account: active?.login,
    accounts: accountDetails.map((a) => a.login),
    accountDetails,
    scopes: active?.scopes ?? [],
    hasWorkflowScope: active?.hasWorkflowScope ?? false,
  }
}

async function checkAtlas({ run }: { run: RunFn }): Promise<CliStatus> {
  if (!(await isOnPath({ bin: 'atlas', run }))) return { installed: false, authed: false, accounts: [] }
  const result = await run({ cmd: 'atlas', args: ['auth', 'whoami'] })
  const authed = result.code === 0
  const account = authed ? parseAtlasAccount(`${result.stdout}\n${result.stderr}`) : undefined
  // Atlas identity is a named PROFILE, not an account — `accounts` carries the
  // profile names a run can target with `--profile` (T-097).
  const profiles = await run({ cmd: 'atlas', args: ['config', 'ls', '--output', 'json'] })
  const accounts = profiles.code === 0 ? parseAtlasProfiles(profiles.stdout) : []
  return { installed: true, authed, account, accounts }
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
