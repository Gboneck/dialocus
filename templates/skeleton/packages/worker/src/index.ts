import { onRequest } from 'firebase-functions/v2/https'

/**
 * Trivial HTTP function so `firebase deploy --only functions` has something to
 * pick up and the package proves it builds. Replace with real background or
 * scheduled work as the project grows.
 */
export const health = onRequest((_req, res) => {
  res.json({ ok: true })
})
