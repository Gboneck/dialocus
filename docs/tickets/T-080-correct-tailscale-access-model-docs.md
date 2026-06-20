# T-080: Correct the "reachable via Tailscale" access-model claim in docs

## Goal
The docs and a couple of code comments claim the app is reached from mobile **via
Tailscale** and describe it as a "Tailscale-only app." That is no longer true:
Dialocus runs **natively on the Pixel 10's Android VM** and is used in the browser
**on that same device**, so it is always served over `localhost`. There is no
Tailscale anywhere in the actual setup.

This matters beyond pedantry: the Tailscale claim is the *premise* for the
voice-input "secure-context limitation" note (the idea was that a plain-HTTP
Tailscale IP isn't a secure context, so the mic is blocked). On `localhost` that
premise is gone — `localhost` **is** a secure context — so the caveat must be
reframed generically, not deleted (the defensive code in the hook stays).

No behavior changes. This is a documentation + code-comment correction only.

## Work

Replace every **live** assertion that the app is reached via Tailscale with the
accurate access model: **runs natively on the Pixel 10's Android VM and is used
on-device over `localhost`** (single-user, local, no auth — those parts are
unchanged and stay).

### Access-model lines (the "reachable via Tailscale" claim)
- `PRODUCT.md:5` — "Single-user (Neal), local-only, no auth. Reachable via Tailscale."
  → drop the Tailscale sentence; state it runs on-device over localhost.
- `PRODUCT_ZOOMED.md:7` — "Reachable from mobile via Tailscale." → same correction.

### Secure-context / mic caveat (premised on Tailscale being plain-HTTP)
Reword these to a **generic** secure-context note — "works on `localhost`/HTTPS;
requires a secure context" — and remove the "plain-HTTP Tailscale IP" example.
Do **not** remove the caveat or the defensive check it documents; the hook still
guards `navigator.mediaDevices`, and that guard should still be explained.
- `PRODUCT.md:26` — "...not over a plain-HTTP Tailscale IP, where the browser blocks mic access."
- `PRODUCT_ZOOMED.md:277` — the "Secure-context limitation" bullet.
- `ENGINEERING.md:32` — "...not over a plain-HTTP Tailscale IP".
- `ENGINEERING_ZOOMED.md:305` — "undefined over plain-HTTP Tailscale".

### "Tailscale-only app" posture lines (secrets/no-auth tradeoff)
The acknowledged tradeoff (cleartext key on disk, no-auth set/reveal endpoint) is
real and stays — only the **"Tailscale-only"** justification is wrong. Reword to
"single-user, local, on-device app" (matching the existing `.env` posture).
- `PRODUCT_ZOOMED.md:172`
- `ENGINEERING_ZOOMED.md:524`

### Code comments (same false claim — fix in this sweep, no logic change)
- `packages/api/src/routes/secrets.ts:146` — "...single-user, local, Tailscale-only
  app, matching the existing `.env` posture." → drop "Tailscale-only".
- `packages/app/src/hooks/use-voice-recorder.ts:34-35` — the comment says
  `navigator.mediaDevices` is undefined "Over a plain-HTTP Tailscale IP". Reword to
  the generic reason: it's undefined outside a secure context (i.e. non-HTTPS,
  non-`localhost` origin). The code, the `if` check, and the user-facing string
  `'Microphone needs HTTPS or localhost'` are all **unchanged**.

### Explicitly out of scope (leave as-is — historical records, immutable)
- `docs/HANDOFF.md` (T-073/T-074 entries mention Tailscale) — point-in-time
  handoff log of what was built; not a live claim.
- Completed `docs/tickets/T-07x-*.md` (e.g. T-073, T-074) — ✅ done, immutable.
- `tickets/frontend/*` (v1 planning set, FE-001 "usable on mobile via Tailscale")
  — archived initial-commit planning artifacts, not live docs.

Do not edit any of the above. If a grep for `[Tt]ailscale` still returns hits
after this ticket, confirm each remaining hit is one of these historical records.

## Verification
After the edits, `grep -rn "[Tt]ailscale"` across `PRODUCT.md`, `PRODUCT_ZOOMED.md`,
`ENGINEERING.md`, `ENGINEERING_ZOOMED.md`, and `packages/` should return **zero**
hits. (Hits remaining in `docs/HANDOFF.md`, `docs/tickets/`, `tickets/frontend/`,
and `logs/` are expected and intentional.) `tsc --noEmit` stays clean (comment-only
changes to the two source files).

---

## Doc Changes

This ticket **is** a doc change. Required dispositions:

**PRODUCT.md** — UPDATE. Lines 5 and 26 (access model + mic caveat) per Work.

**PRODUCT_ZOOMED.md** — UPDATE. Lines 7, 172, 277 per Work.

**ENGINEERING.md** — UPDATE. Line 32 (mic caveat) per Work.

**ENGINEERING_ZOOMED.md** — UPDATE. Lines 305 and 524 per Work.

No data shape, state machine, or business rule changes — only the stated access
model and the framing of the secure-context caveat. The goal is that a reader
comes away believing the app runs on-device over localhost (true), not over
Tailscale (false).

## QA Flows

N/A — documentation and code-comment text only; no browser-verifiable behavior
changes. (The mic secure-context guard is unchanged; its behavior was already
covered by T-073's QA flows.)

## Changes

Documentation + code-comment correction only — no behavior changes. Replaced every
live "reachable via Tailscale" claim with the accurate access model (runs natively
on the Pixel 10's Android VM, used on-device over `localhost`) and reframed the
mic secure-context caveats generically (works on `localhost`/HTTPS; blocked on a
non-secure origin — plain HTTP that isn't `localhost`), dropping the
"plain-HTTP Tailscale IP" example while keeping the caveat and the defensive guard
it documents.

- **PRODUCT.md** — line 5 (access model: dropped Tailscale, now on-device/localhost);
  line 26 (mic caveat reframed generically).
- **PRODUCT_ZOOMED.md** — line 7 (access model); line 172 ("Tailscale-only" →
  "single-user, local, on-device"); line 277 (Secure-context limitation bullet).
- **ENGINEERING.md** — line 32 (mic caveat reframed generically).
- **ENGINEERING_ZOOMED.md** — line 305 (secure-context detection note); line 524
  ("Tailscale-only" → "single-user, local, on-device").
- **packages/api/src/routes/secrets.ts** — comment at ~line 145 dropped "Tailscale-only".
- **packages/app/src/hooks/use-voice-recorder.ts** — comment at ~line 34 reworded to
  the generic non-secure-origin reason; the `if` check and user-facing string
  `'Microphone needs HTTPS or localhost'` unchanged.

Verification: `grep -rn "[Tt]ailscale"` over PRODUCT.md, PRODUCT_ZOOMED.md,
ENGINEERING.md, ENGINEERING_ZOOMED.md, and `packages/` returns **zero** hits;
remaining hits live only in `docs/HANDOFF.md`, `docs/tickets/`, `tickets/frontend/`,
and `logs/` (all intentional historical records). `pnpm -r run typecheck` clean.
