import 'dotenv/config'
import { connectDb, closeDb } from '../db.js'
import { captureAllEnvFiles } from '../env-capture.js'

/**
 * One-shot maintenance runner for the local `.env` → secrets DB capture (T-076).
 * Run on the machine that has the checkouts and the secrets key, with the API's
 * env (so it has Mongo + `DIALOCUS_SECRETS_KEY`):
 *
 *   pnpm --filter @dialocus/api capture-env
 *
 * A thin wrapper over `captureAllEnvFiles` — all the logic (discovery, flatten,
 * merge) lives in `env-capture.ts`. Idempotent and safe to re-run.
 */
async function main(): Promise<void> {
  await connectDb()
  try {
    await captureAllEnvFiles()
  } finally {
    await closeDb()
  }
}

main().catch((err) => {
  console.error('ERROR: .env capture failed:', err)
  process.exit(1)
})
