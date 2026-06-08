# packages/api — Fastify HTTP API

**Purpose:** The backend HTTP server. Deploys to Cloud Run via the canonical
`deploy.yml`. Boots on port **5174** (override with `PORT`).

**Key files:**
- `src/index.ts` — server entry: registers CORS, serves `GET /api/health`, then
  connects to Mongo.
- `src/db.ts` — native-driver Mongo connection (no ORM).

**Patterns:** Validate at the boundary with Zod — the health route returns
`HealthSchema.parse(...)` from `@__PROJECT_NAME__/shared` so the response shape is
enforced by the same schema the frontend parses. Add routes as
`registerXRoutes({ app })` functions and call them from `start()`.

**Gotcha:** The Mongo connection is best-effort on boot (see `db.ts`) so the
server starts without a database — health must answer regardless. Reads
`MONGO_URI` (the secret name the deploy stack provisions), not `MONGODB_URI`.

**Status:** stable skeleton.
