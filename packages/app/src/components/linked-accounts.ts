import type { AuthStatus } from '../api.js'
import type { Project, UpdateProjectInput } from '@dialocus/shared'

// The project's linked CLI identities (T-099): which host login each CLI runs
// as for this project's provisioning, deploys, and git operations. Pure logic
// for the Deploy-tab "Linked Accounts" section so the option-assembly and
// save-payload rules are testable without rendering; deploy-settings.tsx holds
// the state and renders the selects.

// One select per CLI identity: the ProjectSchema field it edits, and which
// CLI's host logins (from GET /api/provisioning/auth) feed its options.
export const LINKED_ACCOUNT_FIELDS = [
  { key: 'gcloudAccount', label: 'Google Cloud Account', cli: 'gcloud' },
  { key: 'firebaseAccount', label: 'Firebase Account', cli: 'firebase' },
  { key: 'githubAccount', label: 'GitHub Account', cli: 'gh' },
  { key: 'atlasProfile', label: 'Atlas Profile', cli: 'atlas' },
] as const satisfies readonly { key: keyof Project & keyof UpdateProjectInput; label: string; cli: keyof AuthStatus }[]

export type LinkedAccountKey = (typeof LINKED_ACCOUNT_FIELDS)[number]['key']

// Draft select values, one per field. HOST_DEFAULT ('') means "no stored
// identity — use the host's active login", i.e. the field is absent in Mongo.
export type LinkedAccountSelections = Record<LinkedAccountKey, string>

export const HOST_DEFAULT = ''

export const EMPTY_LINKED_ACCOUNT_SELECTIONS: LinkedAccountSelections = {
  gcloudAccount: HOST_DEFAULT,
  firebaseAccount: HOST_DEFAULT,
  githubAccount: HOST_DEFAULT,
  atlasProfile: HOST_DEFAULT,
}

export type LinkedAccountOption = {
  value: string
  label: string
  // The stored identity isn't a login on this host (provisioned from another
  // machine, or the login was removed) — still selectable, just flagged.
  missingOnHost: boolean
}

// The options for one identity select: host default first, then every login on
// this host, then the stored value when it isn't a host login — a stored
// identity must never be silently dropped from the list. `hostAccounts` is
// undefined while the auth probe is still loading (it shells out to the CLIs,
// ~2s): the stored value is listed but not flagged, since "not logged in" can't
// be known yet.
export function linkedAccountOptions({
  hostAccounts,
  storedValue,
}: {
  hostAccounts: string[] | undefined
  storedValue: string | undefined
}): LinkedAccountOption[] {
  const options: LinkedAccountOption[] = [
    { value: HOST_DEFAULT, label: 'Host default (active login)', missingOnHost: false },
    ...(hostAccounts ?? []).map((account) => ({ value: account, label: account, missingOnHost: false })),
  ]
  if (storedValue && !hostAccounts?.includes(storedValue)) {
    const missingOnHost = hostAccounts !== undefined
    options.push({
      value: storedValue,
      label: missingOnHost ? `${storedValue} (not logged in on this host)` : storedValue,
      missingOnHost,
    })
  }
  return options
}

// Seed the draft from the saved project: absent identity → host default.
export function selectionsFromProject(project: Pick<Project, LinkedAccountKey>): LinkedAccountSelections {
  return Object.fromEntries(
    LINKED_ACCOUNT_FIELDS.map((field) => [field.key, project[field.key] ?? HOST_DEFAULT]),
  ) as LinkedAccountSelections
}

// The PUT body for a save: host default clears the field (`null` via
// UpdateProjectSchema — absent means "don't touch", so clearing must be
// explicit), anything else stores the identity.
export function linkedAccountsSavePayload(selections: LinkedAccountSelections): UpdateProjectInput {
  return Object.fromEntries(
    LINKED_ACCOUNT_FIELDS.map((field) => [field.key, selections[field.key] || null]),
  ) as UpdateProjectInput
}
