# __PROJECT_NAME__

A pnpm monorepo on the canonical deploy stack.

## Packages

| Package | Tech | Role |
|---|---|---|
| `packages/app` | Vite + React + TanStack | Frontend SPA → Firebase Hosting |
| `packages/api` | Fastify + MongoDB | HTTP API → Cloud Run |
| `packages/worker` | Firebase Functions | Background / scheduled work |
| `packages/shared` | Zod schemas | Source-of-truth types shared by app + api |

## Run it

```sh
pnpm install
pnpm dev
```

`pnpm dev` brings up the **app on http://localhost:5173** and the **api on
http://localhost:5174**. The app proxies `/api` to the api, so open
http://localhost:5173 and the page shows the API health result.

The api boots without a database; set `MONGO_URI` (and optionally `MONGO_DB`) in
`packages/api/.env` to connect to Mongo.

## Other scripts

- `pnpm build` — build every package (shared → app/api/worker).
- `pnpm typecheck` — typecheck every package.

## Stack standards

This project follows the shared `STANDARDS.md` and `FRONTEND.md`. Deploy config
lives in `.github/workflows/deploy.yml` and `firebase.json`.
