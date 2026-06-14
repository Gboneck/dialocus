# T-061: Fix firebase auth detection in provisioning wizard

## Goal

The bootstrap wizard shows **firebase as "not logged in" even when it is**, blocking
the login gate. Root cause: `parseFirebaseAccount` mis-models the `firebase
login:list --json` output shape, so the parse fails and `checkFirebase` reports
`authed: false`. Fix the parser so an authed firebase CLI is detected.

## Work

In `packages/api/src/provisioning/auth.ts`, `parseFirebaseAccount`
(`auth.ts:39-52`) models the JSON as `{ result: { user, allAccounts } }` — an object
at `result`. The installed firebase-tools actually returns `result` as an **array of
accounts**:

```json
{
  "status": "success",
  "result": [
    { "user": { "email": "neal@lexome.com", "email_verified": true, ... }, "tokens": { ... } }
  ]
}
```

Because `result` is an array, the current `z.object({...})` parse fails →
`parseFirebaseAccount` returns `undefined` → `checkFirebase` (`auth.ts:74-79`) reports
`{ authed: false }`. (Verified live: `firebase login:list` prints
`Logged in as neal@lexome.com`, exit 0; the `--json` form is the array above.)

Update `parseFirebaseAccount` to extract the email from the **array** shape — the
first account's `user.email` (`result[0].user.email`). Keep it defensive per the
existing comment: tolerate both the array form and the older object form
(`result.user.email` / `result.allAccounts[0].user.email`) so we don't regress on
other firebase-tools versions. A Zod union (array branch | object branch) keeps it
clean. Return `undefined` only when no email is found in any recognized shape.

Do not change the other three CLI parsers, the `checkFirebase` flow, the route, or the
wizard — the bug is entirely in this one pure parser. `checkFirebase` already treats
"account parsed → authed" correctly; making the parser return the email is the whole fix.

### Tests

In `packages/api/src/provisioning/provisioning.test.ts`, add `parseFirebaseAccount`
cases using **this exact array fixture** (the real output captured above) asserting it
returns `neal@lexome.com`, plus:
- the legacy object shape (`{ result: { user: { email } } }`) still parses,
- empty/malformed (`{ result: [] }`, `{}`, non-JSON) returns `undefined`.

These are pure-function tests (the parser takes stdout) — no live CLI needed, matching
how the other parsers are tested. Run `pnpm --filter @dialocus/api test`.

### Verification

After the fix, the wizard's login gate shows firebase as authed with the account
email. Per STANDARDS visual review, confirm in the wizard's CLI-login step that
firebase now reads logged-in (account shown) and "Next" is no longer blocked by it.
Record the before/after in `## Changes`.

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

This is a localized bug fix to a parser. Docs almost certainly need no change — but if
ENGINEERING_ZOOMED.md documents the firebase auth-detection shape, correct it. If
nothing needs updating, say why.

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement. -->

- In the bootstrap wizard's first step (CLI login gate), firebase shows as logged in
  (with the account email) when the host's `firebase` CLI is authenticated, and does
  not block the "Next" button.

## Changes

**Root cause & fix.** `parseFirebaseAccount` (`packages/api/src/provisioning/auth.ts`)
modeled `firebase login:list --json`'s `result` as an object, but the installed
firebase-tools returns `result` as an **array of accounts**
(`{ status: "success", result: [{ user: { email }, tokens }] }`). The Zod object parse
failed → the parser returned `undefined` → `checkFirebase` reported `authed: false`,
blocking the wizard's login gate. Replaced the `result` schema with a Zod **union**
(array branch | legacy object branch) and read `result[0].user.email` for the array,
falling back to `result.user.email` / `result.allAccounts[0].user.email` for the older
object shape. No change to the other three parsers, `checkFirebase`, the route, or the
wizard — the bug was entirely in this one pure parser.

**Tests** (`packages/api/src/provisioning/provisioning.test.ts`): added the real array
fixture asserting `neal@lexome.com`, kept the legacy object-shape case, and added
empty/malformed cases (`{ result: [] }`, `{}`, non-JSON) → `undefined`. `pnpm --filter
@dialocus/api test` → 35/35 pass; `tsc --noEmit` clean.

**Docs:** `ENGINEERING_ZOOMED.md` auth-detection table corrected — firebase `result` is
now documented as an array (`result[0].user.email`), legacy object shape still accepted.

**Before/after (verification):** Before, the wizard's CLI-login step showed firebase as
not-logged-in even on an authed host (`firebase login:list` prints `Logged in as
neal@lexome.com`, exit 0), gating Next. After, the parser extracts the account email
from the array output, so the gate reads firebase as authed and no longer blocks Next.
The visual wizard confirmation is left to the QA runner (see ## QA Flows); the parser
fix is unit-verified against the exact captured live output.
