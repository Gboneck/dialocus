# T-099: Linked accounts in project settings

## Goal
Every project — including legacy projects created before T-097 — gets an
editable "Linked Accounts" section in project settings: which gcloud account,
firebase account, GitHub login, and Atlas profile this project's CLI
operations run as. Bootstrap (T-098) sets these for new projects; this ticket
is how legacy projects get them and how any project changes them later
(consumed by teardown/resume today and by deploy/secrets/git ops in T-100).

Depends on T-097 (`gcloudAccount` / `firebaseAccount` / `githubAccount` /
`atlasProfile` on `ProjectSchema` + `UpdateProjectSchema`, and `accounts` in
`GET /api/provisioning/auth`).

## Work

### 1. Linked Accounts section — Deploy subtab
Add a "Linked Accounts" section to the Deploy subtab, below the existing
deploy config (`packages/app/src/components/deploy-settings.tsx`) — these are
infra identities and belong with the other infra params. Follow that file's
existing pattern exactly: declarative field list, values seeded from
`useQuery(['project', projectId], () => projectsApi.get(projectId))`, saved
via `useMutation` → `projectsApi.update` → invalidate `['project', projectId]`
(FRONTEND.md feedback rules: disabled/loading state on save, success/error
feedback, cache invalidation).

Four fields — shadcn Selects, one per CLI:
- Options come from `GET /api/provisioning/auth` (`accounts` per CLI).
- Each select includes an explicit "Host default (active login)" option that
  saves the field as cleared (`null` via `UpdateProjectSchema`) — absent
  fields mean today's implicit behavior, so legacy projects are valid without
  ever touching this section.
- A stored value that is NOT in the current host's account list must still
  render as a selectable option (marked "not logged in on this host") rather
  than being silently dropped — the project may have been provisioned from
  another machine or the login may have been removed.

Layout must hold up on mobile per the T-095 conventions already used in
`project-settings.tsx` (responsive Tailwind, no fixed widths).

### 2. Section framing
One short explanatory line under the heading — e.g. "CLI identities used for
this project's provisioning, deploys, and git operations. Empty = the host's
active login." Whitespace and typography for grouping, no cards, no gray
panels (FRONTEND.md).

### 3. Tests
Hook-level tests for the option assembly (host accounts + stored-but-missing
value + host-default option) and the save payload (clearing sends `null`).

### 4. Visual verification
Per STANDARDS.md: verify the Deploy tab in the browser at mobile (~375px) and
desktop widths, including the stored-but-not-logged-in rendering (can be
simulated by setting a fake account via `PUT /api/projects/:id`).

---

## Doc Changes

When you are done with the work above, you MUST make an intentional decision about each of the following files. Then fill in the `## Changes` section at the bottom of this ticket before closing it.

**PRODUCT.md** — concise product overview: core workflows, state machines, roles, what's built vs missing.

**PRODUCT_ZOOMED.md** — full product detail: state machine specifics, business rule edge cases, data model relationships, integration boundaries, the non-obvious constraints that govern behavior.

**ENGINEERING.md** — engineering overview: architecture, key subsystems, patterns.

**ENGINEERING_ZOOMED.md** — full engineering detail: subsystem internals, data shape, known complexity, sharp edges — the things that would cause a future agent to make a wrong decision if they didn't know.

Update these files when your ticket changes how something works — a state machine, a business rule, data shape, or a non-obvious constraint. The test: would someone reading the docs now have an accurate mental model of what you just built? If not, fix it.

If nothing needed updating, say why.

## QA Flows

<!-- This section is for the QA runner agent, NOT for you to implement.
     Do not write test files, test utilities, or test infrastructure based on this section.
     These flows will be verified by a separate gstack QA agent after your implementation is complete. -->

- User opens Project Settings → Deploy on a legacy project and sees a Linked
  Accounts section with all four fields on "Host default".
- User picks a GitHub account, saves, sees success feedback; reloading the
  page shows the saved value.
- User switches a field back to "Host default", saves, and the value is
  cleared (survives reload).
- On a project whose stored account isn't logged in on this host, the field
  still shows the stored value flagged as not logged in.

## Changes

**Code:**
- New `packages/app/src/components/linked-accounts.ts` — pure rules for the
  section: `LINKED_ACCOUNT_FIELDS` (field key ↔ label ↔ AuthStatus CLI),
  `linkedAccountOptions` (host default first, then host logins, then a stored
  value missing from the host — flagged "(not logged in on this host)" but
  selectable; `hostAccounts === undefined` = auth probe still loading → stored
  value listed unflagged, no false flash), `selectionsFromProject` (absent →
  host default) and `linkedAccountsSavePayload` (host default → `null`, since
  absent means "don't touch" in `UpdateProjectSchema`).
- New `packages/app/src/components/linked-accounts.test.ts` — 7 node --test
  cases covering option assembly (host accounts, stored-in-list, stored-missing,
  CLI absent, auth loading), seeding, and the clear-sends-null payload.
- `packages/app/src/components/deploy-settings.tsx` — "Linked Accounts" section
  below Config: heading + one explanatory line (whitespace grouping, no cards),
  four selects seeded from the `['project', id]` query, options from
  `['provisioning-auth']`, amber hint under a flagged selection, own save
  button (`projectsApi.update` → invalidate) with pending/success/error
  feedback — the file's existing config-save pattern exactly.
- Native `<select>`s, not shadcn: the app has no shadcn select (only Dialog is
  Radix); same deliberate deviation T-098 made and documented for the wizard.

**Docs (intentional decision on each):**
- **PRODUCT.md** — updated: Deploy-tab sentence now mentions the editable
  Linked Accounts (legacy projects included, empty = active login, missing
  identity flagged not dropped).
- **PRODUCT_ZOOMED.md** — updated: "Linked Accounts (T-099)" paragraph in the
  Deploy Dashboard section with the business rules (host-default clears, every
  host login offered, stored-but-missing selectable + flagged, wizard seeds new
  projects / this section serves legacy ones, T-100 consumers).
- **ENGINEERING.md** — updated: `projects` collection line now points at the
  Settings → Deploy editor and `linked-accounts.ts`.
- **ENGINEERING_ZOOMED.md** — updated: "Editing linked identities (T-099)"
  paragraph after the T-097 identity-selection section — component pattern,
  pure-module rules, the auth-probe-loading unflagged edge, and why the save
  maps `''` → `null`.

**QA:** `pnpm -r exec tsc --noEmit` clean; app tests 28/28. Verified live in
the browser on the real (legacy) Dialocus project at 1280px and 375px: all four
fields default to Host default; picked gcloud + GitHub accounts → PUT 200,
"Linked accounts saved", values persist across reload; a fake
`githubAccount: "other-machine-gh"` (set via PUT) renders flagged with the
amber hint; switching back to Host default clears all fields to absent
(record restored to its original legacy state).
