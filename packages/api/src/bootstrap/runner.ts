import { v4 as uuid } from 'uuid'
import type { BootstrapParams, BootstrapRun, BootstrapStepKey, ManualSecrets } from '@dialocus/shared'
import { getDb } from '../db.js'
import { STEP_DEFS } from './steps.js'
import type { StepResult } from './steps.js'
import { buildBootstrapEffects } from './effects.js'
import type { BootstrapEffects } from './effects.js'
import { teardownResource } from './teardown.js'

/**
 * The bootstrap sequencer + run lifecycle.
 *
 * `executeRun` walks the ordered STEP_DEFS, persisting after EVERY transition so a
 * poller sees a faithful picture and a crash is resumable. It starts at the first
 * non-succeeded/non-skipped step (so resume never redoes finished work) and halts
 * on the first failure or on abort. Abort is cooperative: the route flips the run
 * to `aborted` in Mongo and aborts the run's AbortController (killing any in-flight
 * CLI); `executeRun` checks the persisted status before and after each step and
 * stops at the boundary, leaving the interrupted step `pending` so resume retries it.
 *
 * Concurrency: at most one in-flight execution per project, tracked in
 * `activeRuns`. Manual secret VALUES live only in `pendingManualSecrets` (in
 * memory) for the run's lifetime — never in the persisted record.
 */

const activeRuns = new Map<string, AbortController>()
const pendingManualSecrets = new Map<string, ManualSecrets>()

function runs() {
  return getDb().collection('bootstrap_runs')
}

async function readRun(projectId: string): Promise<BootstrapRun | null> {
  const doc = await runs().findOne({ projectId })
  if (!doc) return null
  const { _id, ...run } = doc
  return run as unknown as BootstrapRun
}

async function persistRun(run: BootstrapRun): Promise<void> {
  run.updatedAt = new Date().toISOString()
  await runs().updateOne({ projectId: run.projectId }, { $set: { ...run } }, { upsert: true })
}

export async function getBootstrapRun({ projectId }: { projectId: string }): Promise<BootstrapRun | null> {
  return readRun(projectId)
}

// Insert a fresh run record (all steps pending) without launching execution. The
// seam tests use: they create a run against real Mongo, then drive executeRun with
// faked effects.
export async function createBootstrapRun({ params }: { params: BootstrapParams }): Promise<BootstrapRun> {
  const now = new Date().toISOString()
  const run: BootstrapRun = {
    id: uuid(),
    projectId: uuid(),
    status: 'running',
    currentStepKey: null,
    steps: STEP_DEFS.map((def) => ({ key: def.key, label: def.label, status: 'pending' as const })),
    params,
    createdAt: now,
    updatedAt: now,
  }
  await runs().insertOne({ ...run })
  return run
}

// Kick off async execution with the real effects, wiring the run's abort signal
// into every CLI. Fire-and-forget — the route returns immediately and the UI polls.
function launch({ projectId, manualSecrets }: { projectId: string; manualSecrets?: ManualSecrets }): void {
  const controller = new AbortController()
  activeRuns.set(projectId, controller)
  const effects = buildBootstrapEffects({ signal: controller.signal })
  void executeRun({ projectId, effects, manualSecrets })
    .catch((err) => console.error(`Bootstrap run ${projectId} crashed:`, err))
    .finally(() => activeRuns.delete(projectId))
}

export async function startBootstrapRun({
  params,
  manualSecrets,
}: {
  params: BootstrapParams
  manualSecrets: ManualSecrets
}): Promise<BootstrapRun> {
  const run = await createBootstrapRun({ params })
  pendingManualSecrets.set(run.projectId, manualSecrets)
  launch({ projectId: run.projectId, manualSecrets })
  return run
}

export async function resumeBootstrapRun({
  projectId,
  manualSecrets,
}: {
  projectId: string
  manualSecrets?: ManualSecrets
}): Promise<BootstrapRun | null> {
  const run = await readRun(projectId)
  if (!run) return null
  if (activeRuns.has(projectId)) return run // already executing — resume is a no-op

  run.status = 'running'
  await persistRun(run)
  if (manualSecrets) pendingManualSecrets.set(projectId, manualSecrets)
  launch({ projectId, manualSecrets: manualSecrets ?? pendingManualSecrets.get(projectId) })
  return readRun(projectId)
}

export async function abortBootstrapRun({ projectId }: { projectId: string }): Promise<BootstrapRun | null> {
  const run = await readRun(projectId)
  if (!run) return null
  run.status = 'aborted'
  await persistRun(run)
  activeRuns.get(projectId)?.abort() // kill any in-flight CLI; executeRun halts at the boundary
  return readRun(projectId)
}

// Per-resource, explicit teardown. For each selected step that created a tearable
// resource, run the matching primitive and — on success — flip the step back to
// `pending` so a later resume recreates it. There is NO automatic rollback.
export async function teardownBootstrapResources({
  projectId,
  stepKeys,
  effects = buildBootstrapEffects(),
}: {
  projectId: string
  stepKeys: BootstrapStepKey[]
  effects?: BootstrapEffects
}): Promise<{ run: BootstrapRun; results: { key: BootstrapStepKey; ok: boolean; error?: string }[] } | null> {
  const run = await readRun(projectId)
  if (!run) return null

  const results: { key: BootstrapStepKey; ok: boolean; error?: string }[] = []
  for (const key of stepKeys) {
    const step = run.steps.find((s) => s.key === key)
    if (!step?.createdResource) {
      results.push({ key, ok: false, error: 'Step created no tearable resource' })
      continue
    }
    const outcome = await teardownResource({ resource: step.createdResource, params: run.params, effects })
    results.push({ key, ...outcome })
    if (outcome.ok) {
      step.status = 'pending'
      // `delete` (not `= undefined`) so the field is absent — Mongo stores
      // `undefined` as `null`, which would fail the optional-field schema.
      delete step.createdResource
      delete step.error
      step.detail = 'Torn down'
    }
  }
  await persistRun(run)
  const refreshed = await readRun(projectId)
  return { run: refreshed as BootstrapRun, results }
}

// The core sequencer. Exported for tests, which call it directly with faked
// effects against a real Mongo run record.
export async function executeRun({
  projectId,
  effects,
  manualSecrets,
}: {
  projectId: string
  effects: BootstrapEffects
  manualSecrets?: ManualSecrets
}): Promise<void> {
  for (let i = 0; i < STEP_DEFS.length; i++) {
    const run = await readRun(projectId)
    if (!run) return
    if (run.status === 'aborted') return

    const def = STEP_DEFS[i]
    const step = run.steps[i]
    if (step.status === 'succeeded' || step.status === 'skipped') continue

    step.status = 'running'
    run.status = 'running'
    run.currentStepKey = def.key
    await persistRun(run)

    let result: StepResult
    try {
      result = await def.handler({ projectId, params: run.params, effects, manualSecrets })
    } catch (err) {
      result = { status: 'failed', error: err instanceof Error ? err.message : String(err) }
    }

    // An abort that landed during the step wins: leave the step re-runnable.
    if ((await readRun(projectId))?.status === 'aborted') {
      step.status = 'pending'
      run.status = 'aborted'
      await persistRun(run)
      return
    }

    if (result.status === 'failed') {
      step.status = 'failed'
      step.error = result.error
      if (result.detail !== undefined) step.detail = result.detail
      run.status = 'failed'
      await persistRun(run)
      return
    }

    delete step.error
    if (result.status === 'skipped') {
      step.status = 'skipped'
      step.detail = result.detail
    } else {
      step.status = 'succeeded'
      if (result.detail !== undefined) step.detail = result.detail
      if (result.createdResource !== undefined) step.createdResource = result.createdResource
    }
    await persistRun(run)
  }

  const run = await readRun(projectId)
  if (!run || run.status === 'aborted') return
  run.status = 'completed'
  run.currentStepKey = null
  await persistRun(run)
}
