import type { AuthStatus, GhAccount } from '../../api.js'
import type { BootstrapParams } from '@dialocus/shared'

// The wizard's identity picks — which host login each CLI provisions as (T-098,
// on top of the T-097 backend plumbing). Pure logic so the defaulting rules are
// testable with canned AuthStatus fixtures; the store holds the result, the
// cli-gate step renders the pickers.

export type AccountSelections = {
  gcloud?: string
  firebase?: string
  github?: string
  atlasProfile?: string
  // An auto-defaulted firebase pick follows the gcloud pick (same Google
  // identity is the common case); one the user chose by hand never does.
  firebaseHandPicked: boolean
}

export const EMPTY_ACCOUNT_SELECTIONS: AccountSelections = { firebaseHandPicked: false }

// A persisted pick is only trusted while that login still exists on the host.
function validPick(pick: string | undefined, accounts: string[]): string | undefined {
  return pick && accounts.includes(pick) ? pick : undefined
}

// The firebase login to pair with a gcloud pick: the same email when it's also
// a firebase login, else firebase's active (or first) account.
export function firebaseAccountFor({
  gcloudAccount,
  auth,
}: {
  gcloudAccount: string | undefined
  auth: AuthStatus
}): string | undefined {
  if (gcloudAccount && auth.firebase.accounts.includes(gcloudAccount)) return gcloudAccount
  return auth.firebase.account ?? auth.firebase.accounts[0]
}

// Fill in defaults for every identity the user hasn't (validly) picked:
// gcloud → active, firebase → follows gcloud, gh → active login, atlas → active
// profile. Existing valid picks are kept, so running this again on an auth
// refetch never clobbers a user's choice. Returns `selections` unchanged (same
// reference) when nothing needs to change.
export function withDefaultAccounts({
  selections,
  auth,
}: {
  selections: AccountSelections
  auth: AuthStatus
}): AccountSelections {
  const gcloud = validPick(selections.gcloud, auth.gcloud.accounts) ?? auth.gcloud.account
  const keptFirebase = validPick(selections.firebase, auth.firebase.accounts)
  const firebaseHandPicked = selections.firebaseHandPicked && keptFirebase !== undefined
  const firebase = firebaseHandPicked ? keptFirebase : firebaseAccountFor({ gcloudAccount: gcloud, auth })
  const github = validPick(selections.github, auth.gh.accounts) ?? auth.gh.account
  // atlas reports profiles without marking one active — first is the `default`
  const atlasProfile =
    validPick(selections.atlasProfile, auth.atlas.accounts) ?? auth.atlas.account ?? auth.atlas.accounts[0]

  if (
    gcloud === selections.gcloud &&
    firebase === selections.firebase &&
    github === selections.github &&
    atlasProfile === selections.atlasProfile &&
    firebaseHandPicked === selections.firebaseHandPicked
  ) {
    return selections
  }
  return { gcloud, firebase, github, atlasProfile, firebaseHandPicked }
}

export type AccountKey = 'gcloud' | 'firebase' | 'github' | 'atlasProfile'

// Apply a pick from one of the CLI-row dropdowns. Picking a gcloud account
// drags the firebase pick along (unless the user has hand-picked firebase);
// picking firebase marks it hand-picked so it stops following.
export function withAccountPick({
  selections,
  key,
  value,
  auth,
}: {
  selections: AccountSelections
  key: AccountKey
  value: string
  auth: AuthStatus
}): AccountSelections {
  if (key === 'firebase') return { ...selections, firebase: value, firebaseHandPicked: true }
  if (key === 'gcloud' && !selections.firebaseHandPicked) {
    return { ...selections, gcloud: value, firebase: firebaseAccountFor({ gcloudAccount: value, auth }) }
  }
  return { ...selections, [key]: value }
}

// The gh account whose scopes gate the wizard: the selected login, falling back
// to the active one. Scopes are per login (T-097), so the `workflow` gate must
// look at the pick, not whoever happens to be active.
export function selectedGhAccount({
  auth,
  login,
}: {
  auth: AuthStatus
  login: string | undefined
}): GhAccount | undefined {
  const details = auth.gh.accountDetails
  return (login && details.find((d) => d.login === login)) || details.find((d) => d.active) || details[0]
}

// Stamp the picks onto the derived params as the T-097 BootstrapParams identity
// fields. Unset picks become `undefined`, which JSON-serializes away — the run
// then behaves exactly as before T-097 (active login everywhere).
export function mergeAccountsIntoParams({
  params,
  selections,
}: {
  params: BootstrapParams
  selections: AccountSelections
}): BootstrapParams {
  return {
    ...params,
    gcloudAccount: selections.gcloud,
    firebaseAccount: selections.firebase,
    githubAccount: selections.github,
    atlasProfile: selections.atlasProfile,
  }
}
