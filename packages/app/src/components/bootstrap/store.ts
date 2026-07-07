import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { BootstrapParams } from '@dialocus/shared'
import {
  EMPTY_ACCOUNT_SELECTIONS,
  mergeAccountsIntoParams,
  type AccountSelections,
} from './account-selection.js'

// The masked secret values the wizard collects. Kept as a flat all-strings draft
// (empty string = unset) and converted to `ManualSecrets` only at submit time.
export type SecretsDraft = {
  ANTHROPIC_API_KEY: string
  OPENAI_API_KEY: string
  RESEND_API_KEY: string
}

const EMPTY_SECRETS: SecretsDraft = { ANTHROPIC_API_KEY: '', OPENAI_API_KEY: '', RESEND_API_KEY: '' }

// Draft state for the bootstrap wizard (FRONTEND.md: a wizard auto-saves its draft
// to survive a premature close). The in-flight RUN itself is server state (polled
// via React Query) — this store only holds the pre-run form plus `runProjectId`,
// the handle that switches the modal from "collect inputs" to "watch the run".
interface BootstrapWizardState {
  open: boolean
  step: number // 0 login+name · 1 review · 2 secrets · 3 build/progress
  name: string
  params: BootstrapParams | null
  // Which host login each CLI provisions as (T-098). Kept alongside `params`
  // (not only inside it) because the picks are made on step 0, before derive
  // has produced params; they're stamped onto params as the T-097 identity
  // fields whenever params are set or a pick changes.
  accounts: AccountSelections
  secrets: SecretsDraft
  runProjectId: string | null

  openWizard: () => void
  close: () => void
  setStep: (step: number) => void
  setName: (name: string) => void
  setParams: (params: BootstrapParams) => void
  setAccounts: (accounts: AccountSelections) => void
  updateParam: <K extends keyof BootstrapParams>(key: K, value: BootstrapParams[K]) => void
  setSecret: (key: keyof SecretsDraft, value: string) => void
  setRunProjectId: (projectId: string) => void
  reset: () => void
}

export const useBootstrapWizard = create<BootstrapWizardState>()(
  persist(
    (set) => ({
      open: false,
      step: 0,
      name: '',
      params: null,
      accounts: EMPTY_ACCOUNT_SELECTIONS,
      secrets: EMPTY_SECRETS,
      runProjectId: null,

      openWizard: () => set({ open: true }),
      close: () => set({ open: false }),
      setStep: (step) => set({ step }),
      setName: (name) => set({ name }),
      setParams: (params) =>
        set((s) => ({ params: mergeAccountsIntoParams({ params, selections: s.accounts }) })),
      // Re-stamping params on every pick keeps them in sync when the user
      // changes an account AFTER derive (Back to step 0 with the name unchanged
      // skips re-derive, so setParams won't run again).
      setAccounts: (accounts) =>
        set((s) => ({
          accounts,
          ...(s.params ? { params: mergeAccountsIntoParams({ params: s.params, selections: accounts }) } : {}),
        })),
      updateParam: (key, value) =>
        set((s) => (s.params ? { params: { ...s.params, [key]: value } } : {})),
      setSecret: (key, value) => set((s) => ({ secrets: { ...s.secrets, [key]: value } })),
      setRunProjectId: (runProjectId) => set({ runProjectId }),
      reset: () =>
        set({
          step: 0,
          name: '',
          params: null,
          accounts: EMPTY_ACCOUNT_SELECTIONS,
          secrets: EMPTY_SECRETS,
          runProjectId: null,
        }),
    }),
    {
      name: 'dialocus-bootstrap-wizard',
      // Persist the draft so a premature close doesn't lose progress — but NEVER
      // the secret values. They live only in memory until POSTed to the run.
      partialize: (s) => ({
        step: s.step,
        name: s.name,
        params: s.params,
        accounts: s.accounts, // identities are non-secret
        runProjectId: s.runProjectId,
      }),
    },
  ),
)
