import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { BootstrapParams } from '@dialocus/shared'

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
  secrets: SecretsDraft
  runProjectId: string | null

  openWizard: () => void
  close: () => void
  setStep: (step: number) => void
  setName: (name: string) => void
  setParams: (params: BootstrapParams) => void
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
      secrets: EMPTY_SECRETS,
      runProjectId: null,

      openWizard: () => set({ open: true }),
      close: () => set({ open: false }),
      setStep: (step) => set({ step }),
      setName: (name) => set({ name }),
      setParams: (params) => set({ params }),
      updateParam: (key, value) =>
        set((s) => (s.params ? { params: { ...s.params, [key]: value } } : {})),
      setSecret: (key, value) => set((s) => ({ secrets: { ...s.secrets, [key]: value } })),
      setRunProjectId: (runProjectId) => set({ runProjectId }),
      reset: () => set({ step: 0, name: '', params: null, secrets: EMPTY_SECRETS, runProjectId: null }),
    }),
    {
      name: 'dialocus-bootstrap-wizard',
      // Persist the draft so a premature close doesn't lose progress — but NEVER
      // the secret values. They live only in memory until POSTed to the run.
      partialize: (s) => ({
        step: s.step,
        name: s.name,
        params: s.params,
        runProjectId: s.runProjectId,
      }),
    },
  ),
)
