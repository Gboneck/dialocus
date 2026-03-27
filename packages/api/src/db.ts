import { MongoClient, Db } from 'mongodb'

let client: MongoClient
let db: Db

export async function connectDb(): Promise<Db> {
  const uri = process.env.MONGODB_URI ?? 'mongodb://localhost:27017'
  const dbName = process.env.MONGODB_DB ?? 'dialocus'
  client = new MongoClient(uri)
  await client.connect()
  db = client.db(dbName)
  console.log(`Connected to MongoDB: ${dbName}`)
  return db
}

export function getDb(): Db {
  if (!db) throw new Error('Database not connected. Call connectDb() first.')
  return db
}

export async function closeDb(): Promise<void> {
  if (client) await client.close()
}
