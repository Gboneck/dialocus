import type { Db } from 'mongodb'

/**
 * Database migration core (T-089): copy Dialocus's own collections from one Mongo
 * database to another — built for the localhost → Atlas (`cluster0`) move that the
 * multi-device line of work assumed had happened. Pure, testable logic only: no CLI
 * parsing, no `process.exit`, no network/secret resolution (that lives in the
 * `scripts/migrate-db.ts` runner). The copy is keyed on each collection's app-level
 * NATURAL key (not Mongo `_id`), purely additive/overwriting, and idempotent.
 */

// The single source of truth for what migrates and the natural key each collection
// is matched on. ADD A LINE HERE when you introduce a new Dialocus collection —
// otherwise the migration silently won't carry it. Keys are the app-level natural
// keys every query filters on (see the db.ts collections), NOT Mongo `_id`.
export const MIGRATION_COLLECTIONS = [
  { name: 'projects', key: 'id' },
  { name: 'threads', key: 'id' },
  { name: 'project_secrets', key: 'projectId' },
  { name: 'global_config', key: '_key' },
  { name: 'bootstrap_runs', key: 'id' },
  { name: 'deployments', key: 'id' },
] as const

export type MigrationCollection = { name: string; key: string }

// Conflict policy when the dest already has a doc with the same natural key.
export type MigrationMode = 'skip' | 'overwrite'

// Per-collection outcome. `skippedConflicts` lists the natural-key VALUES (never the
// docs — they may hold ciphertext) that already existed and were left untouched.
export type CollectionReport = {
  collection: string
  sourceCount: number
  inserted: number
  overwritten: number
  skippedConflicts: string[]
}

// Copy one collection, matching on its natural key. Source `_id` is never carried
// across (the dest mints its own); we match only on `key`.
async function migrateCollection({
  source,
  dest,
  name,
  key,
  mode,
  dryRun,
}: {
  source: Db
  dest: Db
  name: string
  key: string
  mode: MigrationMode
  dryRun: boolean
}): Promise<CollectionReport> {
  const sourceDocs = await source.collection(name).find({}).toArray()
  const report: CollectionReport = {
    collection: name,
    sourceCount: sourceDocs.length,
    inserted: 0,
    overwritten: 0,
    skippedConflicts: [],
  }

  for (const doc of sourceDocs) {
    const keyValue = doc[key]
    const existing = await dest.collection(name).findOne({ [key]: keyValue })
    const { _id, ...withoutId } = doc

    if (!existing) {
      if (!dryRun) await dest.collection(name).insertOne(withoutId)
      report.inserted++
    } else if (mode === 'overwrite') {
      if (!dryRun) await dest.collection(name).updateOne({ [key]: keyValue }, { $set: withoutId })
      report.overwritten++
    } else {
      report.skippedConflicts.push(String(keyValue))
    }
  }

  return report
}

/**
 * Copy each collection from `source` to `dest`, keyed on its natural key:
 * - insert when the dest has no doc with that key,
 * - on key collision: skip (default) or overwrite (`$set` source doc minus `_id`),
 * - never delete a dest doc absent from source.
 * Purely additive/overwriting and idempotent — re-running inserts nothing new.
 * `dryRun` produces the same report without writing.
 */
export async function migrateDatabase({
  source,
  dest,
  collections,
  mode,
  dryRun,
}: {
  source: Db
  dest: Db
  collections: readonly MigrationCollection[]
  mode: MigrationMode
  dryRun: boolean
}): Promise<CollectionReport[]> {
  const reports: CollectionReport[] = []
  for (const { name, key } of collections) {
    reports.push(await migrateCollection({ source, dest, name, key, mode, dryRun }))
  }
  return reports
}

/**
 * The guardrail that makes it impossible to write Dialocus's collections into the
 * wrong database. We borrow another project's cluster CREDENTIALS to reach Atlas,
 * but the destination database name must match the source's (`dialocus_v2`) — so
 * even with `lexome-kids`'s URI we can never land on the `lexome-kids` database.
 */
export function assertSafeDestination({
  destDbName,
  sourceDbName,
}: {
  destDbName: string
  sourceDbName: string
}): void {
  if (destDbName !== sourceDbName) {
    throw new Error(
      `Refusing to migrate: destination database "${destDbName}" does not match source database ` +
        `"${sourceDbName}". The migration only ever writes a database of the same name; this rejects ` +
        `landing Dialocus collections on a borrowed cluster's other database (e.g. lexome-kids).`,
    )
  }
}

// The {host, db} a connected handle points at — used only to compare source vs dest.
// SRV connections expose the cluster as `srvHost`; plain connections list hosts.
function connectionTarget(db: Db): { host: string; db: string } {
  const options = db.client.options
  const host = options.srvHost ?? options.hosts.map((h) => `${h.host}:${h.port ?? ''}`).join(',')
  return { host, db: db.databaseName }
}

/**
 * Throws if source and dest resolve to the same {host, db} — migrating a database
 * onto itself would be a no-op at best and a footgun at worst.
 */
export function assertDistinctTargets({ source, dest }: { source: Db; dest: Db }): void {
  const from = connectionTarget(source)
  const to = connectionTarget(dest)
  if (from.host === to.host && from.db === to.db) {
    throw new Error(
      `Refusing to migrate a database onto itself: source and dest both resolve to ${to.db}@${to.host}.`,
    )
  }
}
