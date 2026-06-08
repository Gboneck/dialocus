# packages/app — Vite + React frontend

**Purpose:** The frontend SPA. Deploys to Firebase Hosting via the canonical
`deploy.yml`. Dev server runs on port **5173** and proxies `/api` →
`http://localhost:5174` (the API).

**Key files:**
- `src/main.tsx` — entry: TanStack Query + TanStack Router (one route) + render.
- `src/app.tsx` — placeholder page; fetches `GET /api/health`, parses it with the
  shared `HealthSchema`, and renders loading / error / ok states.

**Patterns (per FRONTEND.md):** Server data goes through TanStack Query
(`useQuery`), never raw `useEffect` fetches. Every async state has visible
feedback — the health page renders distinct pending / error / success UI. Routing
is TanStack Router even with a single route, so adding pages is additive.

**Gotcha:** The `/api` proxy only exists in dev (`vite.config.ts`); in production
Firebase Hosting rewrites `/api/**` to Cloud Run (see `templates/deploy/firebase.json`).
`build` runs `tsc --noEmit` before `vite build` because Vite/esbuild does not
typecheck on its own.

**Status:** stable skeleton.
