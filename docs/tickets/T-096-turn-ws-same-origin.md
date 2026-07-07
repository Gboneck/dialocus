# T-096: Turn stream websocket must connect same-origin (fixes dead streaming over Tailscale)

## Goal
Live chat/turn streaming is dead when the app is opened from a phone via the
Tailscale URL. Messages send fine (POST `/api` rides the Vite proxy), but no
chunks, tool activity, or done events ever arrive — the reply only appears
after a reload.

Root cause: `packages/app/src/hooks/useThreadChat.ts` (`connectToTurn`, lines
33–35) builds the turn-stream websocket URL from the page hostname plus a
hardcoded API port:

```ts
const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
const apiHost = window.location.hostname + ':3061'
const ws = new WebSocket(`${protocol}//${apiHost}/ws/turns/${turnKey}`)
```

On localhost this happens to work (`ws://localhost:3061`). Over Tailscale the
page is `https://<host>.<tailnet>.ts.net` and `tailscale serve` maps only
443 → vite :3060, so the client attempts
`wss://<host>.<tailnet>.ts.net:3061/...` — nothing terminates TLS on 3061 on
the tailnet, the connection fails, and `ws.onerror`/`onclose` swallow it
silently.

The proxy plumbing already exists and is unused: `packages/app/vite.config.ts`
proxies `/ws` → `http://localhost:3061` with `ws: true`, and T-094 verified
that `tailscale serve` proxies websockets. (T-094's ticket even claimed
"nothing hits `:3061` directly" — this hook was the exception.)

## Work

1. In `useThreadChat.ts`, extract the URL construction into a small exported
   pure function in the same file, e.g.:

   ```ts
   export function turnStreamUrl({ locationProtocol, locationHost, turnKey }: {
     locationProtocol: string
     locationHost: string
     turnKey: string
   }): string
   ```

   It must connect **same-origin**: `wss:` when `locationProtocol` is
   `https:`, else `ws:`, and use `locationHost` verbatim (`window.location.host`
   — includes the page's port when there is one). No hardcoded port anywhere.
   `connectToTurn` calls it with `window.location.protocol`,
   `window.location.host`, and the turn key.

   Resulting paths:
   - localhost dev: `ws://localhost:3060/ws/turns/<key>` → vite `/ws` proxy → API :3061
   - Tailscale: `wss://<host>.<tailnet>.ts.net/ws/turns/<key>` → tailscale serve (443) → vite :3060 → API :3061

2. No changes to `vite.config.ts` (the `/ws` proxy with `ws: true` already
   exists) and no API changes.

3. Do NOT touch the "3061" placeholder in
   `packages/app/src/components/project-settings.tsx` — that is an unrelated
   per-project dev-server port setting.

## Tests

Add a vitest unit test for `turnStreamUrl` (colocate as
`useThreadChat.test.ts` next to the hook, matching
`packages/app/src/hooks/generate-next-steps.test.ts` conventions):

- `{ locationProtocol: 'http:', locationHost: 'localhost:3060', turnKey: 'abc' }`
  → `ws://localhost:3060/ws/turns/abc`
- `{ locationProtocol: 'https:', locationHost: 'mac.tail1234.ts.net', turnKey: 'abc' }`
  → `wss://mac.tail1234.ts.net/ws/turns/abc`

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

Update these files when your ticket changes how something works — a state machine, a business rule, data shape, or a non-obvious constraint. The test: would someone reading the docs now have an accurate mental model of what you just built? If not, fix it.

Expected here: ENGINEERING_ZOOMED.md documents the streaming path (`/ws/turns/:turnKey`) — update it to state the client connects same-origin through the Vite `/ws` proxy, never directly to :3061, and why (Tailscale serve exposes only 443).

If nothing needed updating, say why.

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement.
     Do not write test files, test utilities, or test infrastructure based on this section.
     These flows will be verified by a separate gstack QA agent after your implementation is complete. -->

- User opens a thread on `http://localhost:3060`, sends a message; the response
  streams in live (chunks and tool activity appear incrementally, not only
  after reload).
- (Manual, tailnet hardware required) User opens the app at the
  `https://<host>.<tailnet>.ts.net` URL on a phone, sends a message in a
  thread; the response streams in live.

## Changes

**Code:**
- `packages/app/src/hooks/useThreadChat.ts` — extracted `turnStreamUrl({ locationProtocol, locationHost, turnKey })`, an exported pure function that builds the turn-stream websocket URL same-origin: `wss:` when the page is `https:`, else `ws:`, host taken verbatim from `window.location.host` (page port included when present), no hardcoded port. `connectToTurn` now calls it instead of building `<hostname>:3061` inline.
- `packages/app/src/hooks/useThreadChat.test.ts` — new unit tests for `turnStreamUrl` covering both ticket cases (localhost:3060 → `ws://localhost:3060/ws/turns/abc`; ts.net https → `wss://mac.tail1234.ts.net/ws/turns/abc`). Note: written with `node:test`, not vitest — that is what `generate-next-steps.test.ts` (the conventions reference) and the package's `test` script actually use.
- No changes to `vite.config.ts` (the `/ws` proxy with `ws: true` already existed) and no API changes. The `:3061` placeholder in `project-settings.tsx` untouched per the ticket.

**Docs:**
- **ENGINEERING_ZOOMED.md** — "Frontend-Backend Communication" now documents the streaming path constraint: the turn-stream websocket connects same-origin via `turnStreamUrl`, never directly to `:3061`, because locally the Vite `/ws` proxy forwards to the API and over Tailscale `tailscale serve` exposes only 443 (a direct `:3061` connection fails silently — sends work, chunks never arrive). The T-094 Tailscale section's `/ws/turns` bullet notes that its "nothing hits `:3061`" claim had this one exception, fixed here.
- **ENGINEERING.md** — the T-094 bullet's "nothing hits `:3061` from outside" claim annotated as true since T-096, naming the fixed exception.
- **PRODUCT.md / PRODUCT_ZOOMED.md** — no changes: they already describe phone-over-Tailscale live chat as the product behavior; this ticket fixes the implementation to match, changing no workflow, state machine, or business rule.

**Verified:** `tsc --noEmit` clean; all 10 app tests pass; live probe confirmed a websocket to `ws://localhost:3060/ws/turns/<key>` opens through the Vite `/ws` proxy and reaches the API.
