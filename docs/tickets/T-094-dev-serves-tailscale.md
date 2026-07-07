# T-094: `pnpm dev` also serves the app over Tailscale HTTPS

## Goal
Dialocus is moving off the on-device (Pixel Android VM / `localhost`) setup: the
dev server now runs on a host machine and is used from other devices (primarily
the phone) over the tailnet. Running `pnpm dev` should therefore *also* expose
the app at `https://<host>.<tailnet>.ts.net` via `tailscale serve`, automatically,
whenever Tailscale is available on the host — and degrade silently to
localhost-only when it isn't.

HTTPS (not a raw `--host` bind) is the point: the `ts.net` origin is a secure
context, so the PWA install (T-081) and the mic/voice input (T-073) work from
the phone. A plain-HTTP tailscale-IP bind would block both.

Decisions already made (do not re-litigate):
- **Auto-detect, not opt-in.** Plain `pnpm dev` serves Tailscale whenever the
  host has a running Tailscale; escape hatch `DIALOCUS_NO_TAILSCALE=1` skips it.
- **Never fatal.** Tailscale missing, logged out, or `serve` failing must warn
  and continue with a normal localhost-only dev session. No new dependencies.
- **Torn down on exit.** Killing dev must not leave a stale serve mapping.

## Work

### 1. Dev wrapper — `scripts/dev.mjs`
Root `package.json` `dev` script becomes `node scripts/dev.mjs` (which then runs
the existing `pnpm --parallel -r run dev`). Plain Node, zero dependencies. Flow:

1. **Skip check** — if `DIALOCUS_NO_TAILSCALE=1`, go straight to step 4.
2. **Detect Tailscale** — resolve the CLI: `tailscale` on `PATH`, falling back to
   the macOS app-bundle binary `/Applications/Tailscale.app/Contents/MacOS/Tailscale`
   (the Mac App Store install does not put `tailscale` on `PATH` — real gotcha).
   Run `tailscale status --json`; usable only when it succeeds and
   `BackendState === "Running"`. CLI missing / command fails / not running →
   one-line `WARN` (say why: not installed vs not running) and continue to step 4.
3. **Serve** — run `tailscale serve` in **foreground mode** proxying HTTPS :443 →
   `http://localhost:3060` (the Vite port — the whole app is that one origin;
   `/api`, `/ws`, `/events` ride the existing Vite proxy), kept as a child
   process. Foreground mode is deliberate: killing the child removes the
   mapping, so teardown is free and we never `tailscale serve reset` (which
   would clobber unrelated serve config on the machine). Print the URL once,
   derived from `Self.DNSName` in the status JSON (strip the trailing dot):
   `Tailscale: https://<dnsname>/`. If the serve child fails to start or dies
   mid-session, WARN and leave the dev processes running.
4. **Run dev** — spawn `pnpm --parallel -r run dev` with inherited stdio (the
   current behavior, unchanged output).
5. **Shutdown** — on SIGINT/SIGTERM or either child exiting, kill both children
   and exit with the dev process's code. Ctrl-C must reliably kill the serve
   child (no orphaned mapping).

Keep the script thin orchestration. Extract the pure decisions — parse
`tailscale status --json` output into `{ usable, reason, dnsName }` and build
the printed URL — as exported functions in the script (or a sibling module) with
a small `node --test` test file (`scripts/dev-tailscale.test.mjs` or similar)
covering: running state, stopped state, malformed/missing JSON, trailing-dot
DNSName.

### 2. Vite config — accept the tailnet origin
`packages/app/vite.config.ts`:
- Add `server.allowedHosts: ['.ts.net']` — Vite 6's DNS-rebind guard rejects
  the MagicDNS `Host` header otherwise (the request 403s with "host not allowed").
- **HMR through the proxy:** from `https://<host>.ts.net` the HMR websocket must
  connect as `wss` on 443 (tailscale serve proxies websockets), while plain
  `http://localhost:3060` keeps working unchanged. Recent Vite defaults derive
  the HMR host/port/protocol from the page origin when `server.hmr` is not
  explicitly configured — so first verify both origins with **no** hmr config;
  only add `server.hmr` knobs if one of them is actually broken, and if so the
  fix must not break the other origin (a hardcoded `clientPort: 443` that kills
  localhost HMR is not acceptable).

### 3. Sanity checks over the tunnel
Verify (manually, from a second device or `curl` against the ts.net URL):
- App shell loads over `https://<host>.ts.net/`.
- An `/api` call succeeds through the chain (tailscale serve → vite proxy → API).
- `/events` (SSE) streams — not buffered to death — and `/ws` upgrades.
- HMR: edit a component, browser tab on the ts.net origin hot-updates.
- `DIALOCUS_NO_TAILSCALE=1 pnpm dev` and a no-tailscale machine both run a
  normal localhost dev session with a WARN, exit code unaffected.

No API changes: Fastify already binds `0.0.0.0`, and nothing hits `:3061`
directly from outside — everything goes through the single `:3060` origin.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

Required dispositions for this ticket:

**PRODUCT.md** — UPDATE. The access-model line (currently "runs on-device over
`localhost`", set by T-080) is stale again: the app now runs on a host machine
and is used from other devices over Tailscale HTTPS (`https://<host>.ts.net`),
with `localhost` still working on the host itself. Still single-user, no auth —
the tailnet is the perimeter. The mic/voice note simplifies: both supported
origins (`localhost` and the ts.net HTTPS origin) are secure contexts.

**PRODUCT_ZOOMED.md** — UPDATE. Same access-model correction (line ~7), the
"single-user, local, on-device" posture phrasing where it justifies the
secrets/no-auth tradeoff (now: single-user, tailnet-only perimeter), and the
secure-context limitation bullet.

**ENGINEERING.md** — UPDATE. Dev-server bullet: `pnpm dev` = `scripts/dev.mjs`
wrapper → auto `tailscale serve` (HTTPS :443 → vite :3060, foreground child,
non-fatal, `DIALOCUS_NO_TAILSCALE=1` escape hatch) → `pnpm --parallel -r run dev`.
Mention `allowedHosts: ['.ts.net']` and the single-origin proxy chain.

**ENGINEERING_ZOOMED.md** — UPDATE. The sharp edges: macOS app-bundle CLI path
fallback, foreground-serve-as-teardown rationale (never `serve reset`), Vite 6
allowedHosts requirement, and whatever the HMR verification concluded (config
added or default behavior confirmed).

Note: T-080 (✅, immutable) scrubbed Tailscale from these docs because the
access model was on-device at the time. This ticket changes the access model
back on purpose — update the live docs; do not touch T-080's ticket file.

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement.
     Do not write test files, test utilities, or test infrastructure based on this section.
     These flows will be verified by a separate gstack QA agent after your implementation is complete. -->

The Tailscale leg needs a tailnet and a second device, so it is covered by the
manual sanity checks in Work §3, not browser QA. Browser-verifiable here is the
no-regression path:

- With the dev stack started via the new `pnpm dev`, the app loads normally at
  `http://localhost:3060` — projects list renders, a thread opens, sending a
  message streams a response (proves the wrapper spawns the same dev processes
  and the vite config changes didn't break the localhost origin).

## Changes

- **Created `scripts/dev.mjs`** — the `pnpm dev` wrapper (root `package.json` `dev` → `node scripts/dev.mjs`). Detects Tailscale (`tailscale` on PATH, falling back to the macOS app-bundle binary), requires `BackendState === "Running"` + `Self.DNSName`, then spawns `tailscale serve --https=443 http://localhost:3060` as a foreground child (teardown = killing it; never `serve reset`) and prints `Tailscale: https://<dnsname>/` once, before spawning the unchanged `pnpm --parallel -r run dev` with inherited stdio. Never fatal: every unusable-Tailscale path is one `WARN:` + a localhost-only session; `DIALOCUS_NO_TAILSCALE=1` skips detection entirely; dev's exit code propagates; SIGINT/SIGTERM kill both children. Beyond the ticket flow: serve's stdout is watched for Tailscale's "Serve is not enabled on your tailnet" message (printed while serve *waits* for the one-time admin-console toggle) and surfaced as a WARN with the enable URL — otherwise the HTTPS URL would look alive but be dead.
- **Created `scripts/dev-tailscale.mjs`** — the pure decisions (`evaluateTailscaleStatus` → `{ usable, reason, dnsName }` with trailing-dot stripping; `tailscaleAppUrl`), no subprocess/fs.
- **Created `scripts/dev-tailscale.test.mjs`** — `node --test`, 9 tests: running / stopped / NeedsLogin / malformed / empty / non-object JSON / missing DNSName / trailing-dot / URL build. All pass.
- **Modified `packages/app/vite.config.ts`** — `server.allowedHosts: ['.ts.net']` (Vite 6 DNS-rebind guard 403s the MagicDNS Host header otherwise). **No `server.hmr` config added** — verified from the injected `/@vite/client` constants that the defaults derive wss/host/port from the page origin, correct for both origins.
- **Modified root `package.json`** — `dev` script.
- **Sanity checks (Work §3):** verified with the real serve child + curl with the ts.net Host header (the exact request shape serve forwards): app shell 200, `/api/projects` 200 through vite proxy → API, `/ws/turns/:key` 101 upgrade; teardown leaves no serve process/config; skip-path + exit-code propagation verified with a shimmed `pnpm`. **The true TLS leg could not be completed on this host: Serve is not yet enabled on this tailnet** — one-time toggle at https://login.tailscale.com/f/serve?node=niAfXpZydr11CNTRL (the wrapper WARNs this URL at startup until it's flipped). `/events` turned out to be vestigial — no such API route exists anymore (streaming rides `/api` fetch-streaming + `/ws`); the vite proxy/SW entries were left alone.

**Doc dispositions (all UPDATE per ticket):**
- **PRODUCT.md** — access-model line rewritten (host machine + tailnet HTTPS perimeter, `localhost` still works on the host); mic/voice note simplified (both supported origins are secure contexts); PWA "on-device `localhost` setup" phrase updated to both origins; "on-device server" → "dev server".
- **PRODUCT_ZOOMED.md** — same access-model line (line 7); secrets/no-auth tradeoff posture now "single-user, tailnet-only perimeter"; secure-context limitation bullet lists both qualifying origins; "on-device server" → "dev server".
- **ENGINEERING.md** — new "Tailscale dev serving (T-094)" Key Subsystems bullet (wrapper → foreground serve → dev, non-fatal, escape hatch, allowedHosts, single-origin proxy chain); How to Run line updated.
- **ENGINEERING_ZOOMED.md** — new "Tailscale dev serving (T-094)" section under How to Run with the sharp edges: app-bundle CLI fallback, foreground-serve-as-teardown (never `serve reset`), the not-enabled-on-tailnet waiting behavior + CT-log note, Vite 6 allowedHosts, and the HMR verification conclusion (defaults confirmed, no config; hardcoded `clientPort: 443` would break localhost); `/events` vestigiality noted.
