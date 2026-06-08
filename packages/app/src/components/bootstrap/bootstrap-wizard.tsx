import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '../ui/dialog.js'
import { useBootstrapWizard } from './store.js'
import { CliGateStep } from './cli-gate-step.js'
import { ReviewStep } from './review-step.js'
import { SecretsStep } from './secrets-step.js'
import { ProgressStep } from './progress-step.js'

const STEP_LABELS = ['Login', 'Review', 'Secrets', 'Build']

// The new-project path: name + CLI login → review derived settings → secrets →
// watch the provisioning run. The draft is persisted (store.ts), and once a run
// has started, reopening jumps straight to the live progress view regardless of
// which step the draft left off on.
export function BootstrapWizard() {
  const { open, close, step, runProjectId } = useBootstrapWizard()
  const activeStep = runProjectId ? 3 : step

  return (
    <Dialog open={open} onOpenChange={(isOpen) => { if (!isOpen) close() }}>
      <DialogContent sizeClassName="max-w-2xl max-h-[85vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>New project</DialogTitle>
          <DialogDescription>
            Spin up a deploy-ready project — name it, confirm your CLI logins, review the settings, and
            watch it provision.
          </DialogDescription>
        </DialogHeader>

        <StepIndicator activeStep={activeStep} />

        {activeStep === 0 && <CliGateStep />}
        {activeStep === 1 && <ReviewStep />}
        {activeStep === 2 && <SecretsStep />}
        {activeStep === 3 && <ProgressStep />}
      </DialogContent>
    </Dialog>
  )
}

function StepIndicator({ activeStep }: { activeStep: number }) {
  return (
    <div className="flex items-center gap-2 mb-5">
      {STEP_LABELS.map((label, index) => (
        <div key={label} className="flex items-center gap-2">
          <span
            className={`text-xs ${
              index === activeStep ? 'text-white font-medium' : index < activeStep ? 'text-gray-400' : 'text-gray-600'
            }`}
          >
            {label}
          </span>
          {index < STEP_LABELS.length - 1 && <span className="text-gray-700">›</span>}
        </div>
      ))}
    </div>
  )
}
