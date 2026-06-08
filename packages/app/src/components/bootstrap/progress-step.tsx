import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { Check, X, Loader2, Minus, Circle, ExternalLink, Trash2 } from 'lucide-react'
import type { BootstrapRun, BootstrapStep, BootstrapStepKey, ManualSecrets, CreatedResource } from '@dialocus/shared'
import { bootstrapApi } from '../../api.js'
import { useBootstrapWizard } from './store.js'
import type { SecretsDraft } from './store.js'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '../ui/dialog.js'

// Convert the all-strings draft into the run's secret payload, dropping unset
// optionals so the schema's `.min(1)` never sees an empty string.
function toManualSecrets(secrets: SecretsDraft): ManualSecrets {
  return {
    ANTHROPIC_API_KEY: secrets.ANTHROPIC_API_KEY.trim(),
    ...(secrets.OPENAI_API_KEY.trim() ? { OPENAI_API_KEY: secrets.OPENAI_API_KEY.trim() } : {}),
    ...(secrets.RESEND_API_KEY.trim() ? { RESEND_API_KEY: secrets.RESEND_API_KEY.trim() } : {}),
  }
}

const RESOURCE_LABELS: Record<CreatedResource['kind'], string> = {
  directory: 'project directory',
  gcpProject: 'GCP project',
  serviceAccountKey: 'service account key',
  firebaseHostingSite: 'Firebase hosting site',
  atlasDbUser: 'Atlas database user',
  githubRepo: 'GitHub repository',
}

export function ProgressStep() {
  const { params, secrets, runProjectId, setRunProjectId, setStep, reset, close } = useBootstrapWizard()
  const queryClient = useQueryClient()

  const startMutation = useMutation({
    mutationFn: () => bootstrapApi.start({ params: params!, manualSecrets: toManualSecrets(secrets) }),
    onSuccess: (run) => {
      queryClient.setQueryData(['bootstrap', run.projectId], run)
      queryClient.invalidateQueries({ queryKey: ['projects'] })
      setRunProjectId(run.projectId)
    },
  })

  const runQuery = useQuery({
    queryKey: ['bootstrap', runProjectId],
    queryFn: () => bootstrapApi.get(runProjectId!),
    enabled: !!runProjectId,
    // Poll quickly while a step is advancing; stop once the run is at rest
    // (completed/paused/aborted/failed) — those only change on user action.
    refetchInterval: (query) => ((query.state.data as BootstrapRun | undefined)?.status === 'running' ? 1500 : false),
  })

  // Pre-run: final confirmation before provisioning real cloud resources.
  if (!runProjectId) {
    return (
      <div className="space-y-5">
        <p className="text-sm text-gray-400">
          Ready to provision <span className="text-white">{params?.name}</span>. This creates real cloud
          resources (GCP, Firebase{params?.atlasProjectId ? ', Atlas' : ''}, GitHub) and writes secrets.
        </p>
        {startMutation.isError && (
          <p className="text-sm text-red-400">{(startMutation.error as Error).message}</p>
        )}
        <div className="mt-6 flex items-center justify-between">
          <button onClick={() => setStep(2)} className="text-sm text-gray-400 hover:text-white px-2 py-1.5">
            Back
          </button>
          <button
            onClick={() => startMutation.mutate()}
            disabled={startMutation.isPending}
            className="text-sm bg-blue-600 text-white rounded px-4 py-1.5 hover:bg-blue-500 disabled:opacity-50"
          >
            {startMutation.isPending ? 'Starting…' : 'Start bootstrap'}
          </button>
        </div>
      </div>
    )
  }

  if (runQuery.isLoading || !runQuery.data) {
    return <p className="text-sm text-gray-500">Loading run…</p>
  }

  return (
    <RunView
      run={runQuery.data}
      secrets={secrets}
      onUpdateRun={(run) => queryClient.setQueryData(['bootstrap', run.projectId], run)}
      onStartOver={() => reset()}
      onOpenProject={() => {
        reset()
        close()
      }}
    />
  )
}

function RunView({
  run,
  secrets,
  onUpdateRun,
  onStartOver,
  onOpenProject,
}: {
  run: BootstrapRun
  secrets: SecretsDraft
  onUpdateRun: (run: BootstrapRun) => void
  onStartOver: () => void
  onOpenProject: () => void
}) {
  const navigate = useNavigate()
  const [teardownTarget, setTeardownTarget] = useState<BootstrapStep | null>(null)

  const abortMutation = useMutation({
    mutationFn: () => bootstrapApi.abort(run.projectId),
    onSuccess: onUpdateRun,
  })

  const resumeMutation = useMutation({
    // Re-supply the draft secrets if we still hold them (the run needs them again
    // if the server process was restarted); otherwise the in-memory map covers it.
    mutationFn: () =>
      bootstrapApi.resume(
        run.projectId,
        secrets.ANTHROPIC_API_KEY.trim() ? toManualSecrets(secrets) : undefined,
      ),
    onSuccess: onUpdateRun,
  })

  const teardownMutation = useMutation({
    mutationFn: (stepKey: BootstrapStepKey) => bootstrapApi.teardown(run.projectId, [stepKey]),
    onSuccess: (result) => {
      onUpdateRun(result.run)
      setTeardownTarget(null)
    },
  })

  const canResume = run.status === 'paused' || run.status === 'aborted' || run.status === 'failed'

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <StatusBadge status={run.status} />
        <button onClick={onStartOver} className="text-xs text-gray-500 hover:text-gray-300">
          Start over
        </button>
      </div>

      {run.status === 'aborted' && (
        <p className="text-xs text-gray-400">Aborted at a step boundary. Nothing was deleted — resume to continue.</p>
      )}

      <div>
        {run.steps.map((step) => (
          <StepRow
            key={step.key}
            step={step}
            onTeardown={() => setTeardownTarget(step)}
            tearingDown={teardownMutation.isPending && teardownMutation.variables === step.key}
          />
        ))}
      </div>

      {(abortMutation.isError || resumeMutation.isError || teardownMutation.isError) && (
        <p className="text-sm text-red-400">
          {((abortMutation.error || resumeMutation.error || teardownMutation.error) as Error).message}
        </p>
      )}

      <div className="mt-6 flex items-center justify-end gap-2">
        {run.status === 'running' && (
          <button
            onClick={() => abortMutation.mutate()}
            disabled={abortMutation.isPending}
            className="text-sm border border-gray-600 text-gray-300 rounded px-4 py-1.5 hover:bg-gray-700/50 disabled:opacity-50"
          >
            {abortMutation.isPending ? 'Aborting…' : 'Abort'}
          </button>
        )}
        {canResume && (
          <button
            onClick={() => resumeMutation.mutate()}
            disabled={resumeMutation.isPending}
            className="text-sm bg-blue-600 text-white rounded px-4 py-1.5 hover:bg-blue-500 disabled:opacity-50"
          >
            {resumeMutation.isPending ? 'Resuming…' : 'Resume'}
          </button>
        )}
        {run.status === 'completed' && (
          <button
            onClick={() => {
              navigate({ to: '/projects/$projectId', params: { projectId: run.projectId } })
              onOpenProject()
            }}
            className="flex items-center gap-1.5 text-sm bg-blue-600 text-white rounded px-4 py-1.5 hover:bg-blue-500"
          >
            Open project <ExternalLink size={14} />
          </button>
        )}
      </div>

      <TeardownConfirm
        target={teardownTarget}
        pending={teardownMutation.isPending}
        onCancel={() => setTeardownTarget(null)}
        onConfirm={(stepKey) => teardownMutation.mutate(stepKey)}
      />
    </div>
  )
}

function StepRow({
  step,
  onTeardown,
  tearingDown,
}: {
  step: BootstrapStep
  onTeardown: () => void
  tearingDown: boolean
}) {
  return (
    <div className="flex items-start gap-3 py-2.5 border-b border-gray-700/60 last:border-0">
      <span className="mt-0.5 flex-shrink-0">
        <StepIcon status={step.status} />
      </span>
      <div className="min-w-0 flex-1">
        <span className="text-sm text-white">{step.label}</span>
        {step.detail && <span className="block text-xs text-gray-500">{step.detail}</span>}
        {step.error && <span className="block text-xs text-red-400">{step.error}</span>}
      </div>
      {step.createdResource && step.status === 'succeeded' && (
        <button
          onClick={onTeardown}
          disabled={tearingDown}
          className="flex items-center gap-1 text-xs text-red-400 border border-red-700/60 rounded px-2 py-1 hover:bg-red-900/30 disabled:opacity-50 flex-shrink-0"
        >
          <Trash2 size={12} />
          {tearingDown ? 'Tearing down…' : 'Tear down'}
        </button>
      )}
    </div>
  )
}

function StepIcon({ status }: { status: BootstrapStep['status'] }) {
  switch (status) {
    case 'succeeded':
      return <Check size={16} className="text-green-400" />
    case 'failed':
      return <X size={16} className="text-red-400" />
    case 'running':
      return <Loader2 size={16} className="text-blue-400 animate-spin" />
    case 'skipped':
      return <Minus size={16} className="text-gray-500" />
    default:
      return <Circle size={16} className="text-gray-600" />
  }
}

function StatusBadge({ status }: { status: BootstrapRun['status'] }) {
  const styles: Record<BootstrapRun['status'], string> = {
    running: 'bg-blue-500/20 text-blue-300',
    completed: 'bg-green-500/20 text-green-300',
    failed: 'bg-red-500/20 text-red-300',
    aborted: 'bg-gray-500/20 text-gray-300',
    paused: 'bg-amber-500/20 text-amber-300',
  }
  return <span className={`text-xs rounded px-2 py-0.5 capitalize ${styles[status]}`}>{status}</span>
}

function TeardownConfirm({
  target,
  pending,
  onCancel,
  onConfirm,
}: {
  target: BootstrapStep | null
  pending: boolean
  onCancel: () => void
  onConfirm: (stepKey: BootstrapStepKey) => void
}) {
  const resourceLabel = target?.createdResource ? RESOURCE_LABELS[target.createdResource.kind] : ''
  return (
    <Dialog open={target !== null} onOpenChange={(open) => { if (!open) onCancel() }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Tear down {resourceLabel}</DialogTitle>
          <DialogDescription>
            This permanently destroys the {resourceLabel}
            {target?.createdResource ? ` (${target.createdResource.ref})` : ''}. This cannot be undone. The
            step returns to pending so a resume can recreate it.
          </DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <button
            onClick={onCancel}
            className="px-3 py-1.5 text-sm rounded border border-gray-600 text-gray-300 hover:bg-gray-700"
          >
            Cancel
          </button>
          <button
            onClick={() => target && onConfirm(target.key)}
            disabled={pending}
            className="px-3 py-1.5 text-sm rounded bg-red-600 hover:bg-red-500 text-white disabled:opacity-50"
          >
            {pending ? 'Tearing down…' : 'Tear down'}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
