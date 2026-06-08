import { useBootstrapWizard } from './store.js'
import { LabeledInput, WizardFooter } from './field.js'

// The un-mintable secrets the run needs. Masked inputs; values are sent to the
// run on start and written server-side — never echoed back, never persisted in
// the wizard's localStorage draft.
export function SecretsStep() {
  const { secrets, setSecret, setStep } = useBootstrapWizard()
  const canNext = secrets.ANTHROPIC_API_KEY.trim().length > 0

  return (
    <div className="space-y-5">
      <p className="text-sm text-gray-400">
        These can&apos;t be auto-minted. They&apos;re written to the project&apos;s secret store and
        never shown again.
      </p>

      <LabeledInput
        label="ANTHROPIC_API_KEY (required)"
        type="password"
        value={secrets.ANTHROPIC_API_KEY}
        onChange={(v) => setSecret('ANTHROPIC_API_KEY', v)}
        placeholder="sk-ant-…"
        autoFocus
      />
      <LabeledInput
        label="OPENAI_API_KEY (optional)"
        type="password"
        value={secrets.OPENAI_API_KEY}
        onChange={(v) => setSecret('OPENAI_API_KEY', v)}
        placeholder="sk-…"
      />
      <LabeledInput
        label="RESEND_API_KEY (optional)"
        type="password"
        value={secrets.RESEND_API_KEY}
        onChange={(v) => setSecret('RESEND_API_KEY', v)}
        placeholder="re_…"
      />

      <WizardFooter onBack={() => setStep(1)} onNext={() => setStep(3)} nextLabel="Next" nextDisabled={!canNext} />
    </div>
  )
}
