import { spawn } from 'child_process'

/**
 * The one child-process helper every provisioning primitive runs CLIs through.
 *
 * Lifted from `routes/deploy.ts` / `routes/secrets.ts` so deploy, secrets, and
 * provisioning all share a single `run`. Two non-negotiables it enforces:
 *
 *  1. **Never rejects.** A failed CLI comes back as `{ code, stdout, stderr }`
 *     so a caller can surface the CLI's *own* stderr to the user instead of a
 *     thrown stack trace. (`code: -1` is a spawn error — e.g. binary missing.)
 *  2. **Secrets via stdin, never argv.** `input` is written to the child's
 *     stdin so secret/key values never land in the process list. Callers that
 *     mint or pass secrets (SA keys, DB passwords) MUST use `input`.
 */

export type RunResult = { code: number; stdout: string; stderr: string }

export type RunArgs = {
  cmd: string
  args: string[]
  cwd?: string
  input?: string
  // Extra env vars merged over process.env for the child (T-097: `GH_TOKEN` is
  // how gh commands run as a chosen account — gh has no per-command flag).
  // Values may be secrets: env is process-local and not visible in the process
  // list, so this respects the secrets-never-in-argv contract. Never logged.
  env?: Record<string, string>
  // When provided and aborted, the child is killed (SIGTERM). The bootstrap
  // runner (T-059) wires its run-scoped AbortSignal in so an aborted run halts
  // any in-flight CLI instead of waiting for it to finish.
  signal?: AbortSignal
}

export type RunFn = (args: RunArgs) => Promise<RunResult>

export const run: RunFn = ({ cmd, args, cwd, input, env, signal }) => {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, env ? { cwd, env: { ...process.env, ...env } } : { cwd })
    let stdout = ''
    let stderr = ''
    const onAbort = () => child.kill('SIGTERM')
    if (signal) {
      if (signal.aborted) child.kill('SIGTERM')
      else signal.addEventListener('abort', onAbort, { once: true })
    }
    child.stdout.on('data', (d) => { stdout += d.toString() })
    child.stderr.on('data', (d) => { stderr += d.toString() })
    child.on('error', (err) => { signal?.removeEventListener('abort', onAbort); resolve({ code: -1, stdout, stderr: stderr || err.message }) })
    child.on('close', (code) => { signal?.removeEventListener('abort', onAbort); resolve({ code: code ?? -1, stdout, stderr }) })
    if (input !== undefined) child.stdin.write(input)
    child.stdin.end()
  })
}

// Every provisioning primitive returns this shape: a discriminable `ok` plus the
// failing CLI's stderr (never throws on an *expected* CLI failure). Extra,
// per-primitive fields are intersected on top (e.g. `{ created: boolean }`).
export type ProvisionResult = { ok: boolean; error?: string }

// Turn a non-zero RunResult into a human-facing error message — the CLI's own
// stderr verbatim, falling back to the exit code when it printed nothing.
export function cliError(result: RunResult): string {
  return result.stderr.trim() || `command exited with code ${result.code}`
}

// `which <bin>` — code 0 means the binary resolves on PATH. The installed check
// for every CLI, kept here so it shares the never-throws `run`.
export async function isOnPath({ bin, run: runFn = run }: { bin: string; run?: RunFn }): Promise<boolean> {
  const result = await runFn({ cmd: 'which', args: [bin] })
  return result.code === 0
}

// JSON.parse that returns undefined instead of throwing on malformed CLI output —
// auth/list parsers stay pure and total (no try/catch at every call site).
export function safeJsonParse(text: string): unknown {
  try {
    return JSON.parse(text)
  } catch {
    return undefined
  }
}
