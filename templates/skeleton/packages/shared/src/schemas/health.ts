import { z } from 'zod'

/**
 * Shape of `GET /api/health`. Defined once here and consumed by both the API
 * (which validates its own response) and the app (which parses the fetch),
 * so the proof that the shared-types wiring works is the same type flowing
 * end to end. Replace with real schemas as the project grows.
 */
export const HealthSchema = z.object({
  ok: z.boolean(),
})

export type Health = z.infer<typeof HealthSchema>
