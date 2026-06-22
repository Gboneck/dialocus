import 'dotenv/config'
import { MongoClient } from 'mongodb'
import type { Db } from 'mongodb'
import { connectDb, closeDb, getDb } from '../db.js'
import { readSecretsStore, resolveEnvironment } from '../secrets-store.js'
import { SecretsLockedError } from '../secrets-crypto.js'
import {
  migrateDatabase,
  assertSafeDestination,
  assertDistinctTargets,
  MIGRATION_COLLECTIONS,
} from '../db-migrate.js'
import type { CollectionReport } from '../db-migrate.js'

/**
 * One-shot runner for the localhost → Atlas (`cluster0`) data move (T-089). The
 * testable copy logic lives in `db-migrate.ts`; this file is the imperative I/O:
 * flag parsing, the destination resolver (network + secrets, deliberately kept out
 * of the pure core), connectivity proof, and the grep-friendly report.
 *
 *   pnpm --filter @dialocus/api migrate-db            # dry-run, skip-on-conflict
 *   pnpm --filter @dialocus/api migrate-db --apply    # perform the copy
 *   pnpm --filter @dialocus/api migrate-db --apply --overwrite   # replace on conflict
 *
 * Source is the API's own env (`MONGODB_URI`/`MONGODB_DB`, this host's localhost).
 * Destination credentials are BORROWED from the `lexome-kids` project's prod
 * `MONGO_URI` (a cluster-wide Atlas user) and the database path is forced to the
 * source db name — so even with that URI we can only ever land on `dialocus_v2`,
 * never the `lexome-kids` database. NEVER prints the URI, credentials, secret
 * values, or document contents.
 */

// The project whose prod Atlas credentials we borrow to reach `cluster0`. Its db
// user is `readWriteAnyDatabase` cluster-wide, so it can write a fresh `dialocus_v2`.
const CREDENTIAL_DONOR_SLUG = 'lexome-kids'

// Host label for log lines — the authority of a connection string WITHOUT the
// `user:pass@` credentials. Safe to print (the cluster hostname isn't a secret).
function hostLabel(uri: string): string {
  const afterScheme = uri.replace(/^mongodb(?:\+srv)?:\/\//, '')
  const afterCreds = afterScheme.includes('@') ? afterScheme.slice(afterScheme.indexOf('@') + 1) : afterScheme
  const slash = afterCreds.indexOf('/')
  const question = afterCreds.indexOf('?')
  const end = [slash, question].filter((i) => i !== -1).sort((a, b) => a - b)[0] ?? afterCreds.length
  return afterCreds.slice(0, end)
}

// Rebuild a connection string with its database path forced to `dbName`, preserving
// scheme, credentials, host and query string. The borrowed `lexome-kids` URI names
// its own database in the path; overriding it is what keeps the migration off the
// customer DB (with `assertSafeDestination` as the belt-and-braces check).
function forceDatabasePath({ uri, dbName }: { uri: string; dbName: string }): string {
  const queryAt = uri.indexOf('?')
  const query = queryAt === -1 ? '' : uri.slice(queryAt)
  const beforeQuery = queryAt === -1 ? uri : uri.slice(0, queryAt)
  const scheme = beforeQuery.match(/^mongodb(?:\+srv)?:\/\//)
  if (!scheme) throw new Error('borrowed MONGO_URI is not a mongodb connection string')
  const authorityAndPath = beforeQuery.slice(scheme[0].length)
  const slash = authorityAndPath.indexOf('/')
  const authority = slash === -1 ? authorityAndPath : authorityAndPath.slice(0, slash)
  return `${scheme[0]}${authority}/${dbName}${query}`
}

/**
 * Resolve the live destination URI by borrowing the `lexome-kids` prod `MONGO_URI`
 * and forcing its database path to the source db name. Throws a clear error — never
 * a silent localhost fallback — when the donor row is missing, its prod `MONGO_URI`
 * is absent, or the secrets store is locked on this host.
 */
async function resolveDestinationUri({ destDbName }: { destDbName: string }): Promise<string> {
  const donor = await getDb().collection('projects').findOne({ slug: CREDENTIAL_DONOR_SLUG })
  if (!donor) {
    throw new Error(
      `Cannot resolve destination: no project with slug "${CREDENTIAL_DONOR_SLUG}" in the local DB ` +
        `to borrow Atlas credentials from.`,
    )
  }

  let borrowed: string | undefined
  try {
    const store = await readSecretsStore({ projectId: donor.id as string })
    borrowed = resolveEnvironment({ store, env: 'prod' })['MONGO_URI']
  } catch (err) {
    if (err instanceof SecretsLockedError) {
      throw new Error(
        'Cannot resolve destination: secrets are LOCKED on this host (no DIALOCUS_SECRETS_KEY / ' +
          `~/.dialocus/secrets-key). The "${CREDENTIAL_DONOR_SLUG}" prod MONGO_URI can't be decrypted.`,
      )
    }
    throw err
  }

  if (!borrowed) {
    throw new Error(
      `Cannot resolve destination: the "${CREDENTIAL_DONOR_SLUG}" project has no prod MONGO_URI in its ` +
        `secrets store.`,
    )
  }

  return forceDatabasePath({ uri: borrowed, dbName: destDbName })
}

// Prove the destination is reachable before writing (mirrors bootstrap-host's
// testMongoConnection). Throws on failure so the runner exits non-zero.
async function pingDestination(dest: Db): Promise<void> {
  await dest.command({ ping: 1 })
}

function printReport({
  reports,
  dest,
  dryRun,
}: {
  reports: CollectionReport[]
  dest: Db
  dryRun: boolean
}): Promise<void[]> {
  return Promise.all(
    reports.map(async (r) => {
      const destCount = await dest.collection(r.collection).countDocuments()
      const line =
        `  ${r.collection}: source=${r.sourceCount} dest=${destCount} ` +
        `inserted=${r.inserted} overwritten=${r.overwritten} skipped=${r.skippedConflicts.length}`
      console.log(line)
      if (r.skippedConflicts.length) {
        console.log(`    skipped-conflict keys: ${r.skippedConflicts.join(', ')}`)
      }
      // Post-apply only: in dry-run the dest legitimately lags (nothing written yet).
      if (!dryRun && destCount < r.sourceCount) {
        console.log(`    WARNING: dest count (${destCount}) is below source count (${r.sourceCount}) for ${r.collection}`)
      }
    }),
  )
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply')
  const overwrite = process.argv.includes('--overwrite')
  const mode = overwrite ? 'overwrite' : 'skip'
  const dryRun = !apply

  const source = await connectDb()
  const sourceUri = process.env.MONGODB_URI ?? 'mongodb://localhost:27017'
  const destUri = await resolveDestinationUri({ destDbName: source.databaseName })

  const destClient = new MongoClient(destUri, { serverSelectionTimeoutMS: 10000 })
  try {
    await destClient.connect()
    const dest = destClient.db() // db from the URI path — forced to the source db name
    await pingDestination(dest)

    assertSafeDestination({ destDbName: dest.databaseName, sourceDbName: source.databaseName })
    assertDistinctTargets({ source, dest })

    console.log(
      `Migrating (${dryRun ? 'dry-run' : 'apply'}, mode=${mode}) ` +
        `source=${source.databaseName}@${hostLabel(sourceUri)} → dest=${dest.databaseName}@${hostLabel(destUri)}`,
    )

    const reports = await migrateDatabase({ source, dest, collections: MIGRATION_COLLECTIONS, mode, dryRun })

    console.log(`\nPer-collection (source vs dest after run):`)
    await printReport({ reports, dest, dryRun })

    console.log(
      `\nMIGRATION: ${dryRun ? 'dry-run' : 'applied'} mode=${mode} ` +
        `source=${source.databaseName}@${hostLabel(sourceUri)} dest=${dest.databaseName}@${hostLabel(destUri)}`,
    )
  } finally {
    await destClient.close().catch(() => {})
    await closeDb()
  }
}

main().catch((err) => {
  console.error('ERROR: migration failed:', err instanceof Error ? err.message : err)
  process.exit(1)
})
