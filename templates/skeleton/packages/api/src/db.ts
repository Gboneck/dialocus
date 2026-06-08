import { MongoClient, Db } from 'mongodb'

/**
 * Native-driver Mongo connection. Connecting is best-effort on boot: if
 * `MONGO_URI` is unset or Atlas is unreachable, we log and keep the server up so
 * the health route still answers (the skeleton must boot without a database).
 * Replace the best-effort connect with a hard failure once routes actually need
 * the DB.
 */

let client: MongoClient | undefined
let db: Db | undefined

export async function connectDb(): Promise<void> {
  const uri = process.env.MONGO_URI
  if (!uri) {
    console.warn('MONGO_URI not set — starting without a database connection')
    return
  }
  try {
    client = new MongoClient(uri)
    await client.connect()
    db = client.db(process.env.MONGO_DB ?? 'app')
    console.log('Connected to MongoDB')
  } catch (err) {
    console.warn('MongoDB connection failed — continuing without it:', err)
  }
}

export function getDb(): Db {
  if (!db) throw new Error('Database not connected. Set MONGO_URI and restart.')
  return db
}

export async function closeDb(): Promise<void> {
  if (client) await client.close()
}
