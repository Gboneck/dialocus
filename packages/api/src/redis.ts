import Redis from 'ioredis'

let redis: Redis | null = null

export function getRedis(): Redis {
  if (!redis) throw new Error('Redis not connected. Call connectRedis() first.')
  return redis
}

export async function connectRedis(): Promise<Redis> {
  const url = process.env.REDIS_URL ?? 'redis://localhost:6379'
  redis = new Redis(url, { maxRetriesPerRequest: 3 })
  await redis.ping()
  console.log('Connected to Redis')
  return redis
}

export async function closeRedis(): Promise<void> {
  if (redis) {
    await redis.quit()
    redis = null
  }
}
