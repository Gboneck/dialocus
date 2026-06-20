import { create } from 'zustand'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { projectsApi, gitApi } from '../api.js'

/**
 * Global "Set up this machine" orchestration (T-078): fan out the per-project setup
 * (clone-if-absent → install) across every project that has a `githubRepo` on
 * record, with per-project progress. It drives the same `gitApi.setup` route the
 * per-project button uses, so there's one "set up a project" code path.
 *
 * The split FRONTEND.md mandates: the project list + each setup's result are server
 * state (React Query), while the in-flight per-project progress is UI orchestration
 * state (this Zustand store). Failures are per-project and non-blocking — one repo
 * failing to install never aborts the rest.
 */

export type ProjectSetupStatus = 'queued' | 'running' | 'done' | 'failed'

export type ProjectSetupProgress = {
  status: ProjectSetupStatus
  // Populated on completion: was a clone needed (false = already present), did the
  // install fully succeed, and the error message when the setup failed outright.
  cloned?: boolean
  installOk?: boolean
  error?: string
}

interface SetupMachineState {
  running: boolean
  progress: Record<string, ProjectSetupProgress>
  begin: (projectIds: string[]) => void
  update: (projectId: string, progress: ProjectSetupProgress) => void
  finish: () => void
  reset: () => void
}

const useSetupMachineStore = create<SetupMachineState>((set) => ({
  running: false,
  progress: {},
  begin: (projectIds) =>
    set({
      running: true,
      progress: Object.fromEntries(projectIds.map((id) => [id, { status: 'queued' as const }])),
    }),
  update: (projectId, progress) =>
    set((state) => ({ progress: { ...state.progress, [projectId]: progress } })),
  finish: () => set({ running: false }),
  reset: () => set({ running: false, progress: {} }),
}))

// The projects eligible for global setup — those with a recorded remote to clone.
export function useSetUpThisMachine() {
  const queryClient = useQueryClient()
  const { running, progress, begin, update, finish, reset } = useSetupMachineStore()

  const { data: projects = [] } = useQuery({
    queryKey: ['projects'],
    queryFn: projectsApi.list,
  })
  const eligible = projects.filter((p) => p.githubRepo)

  // Run setups one project at a time — gentler on a small host than parallel
  // installs, and a clear single-active-project progress trail. A thrown setup is
  // caught and recorded as that project's failure so the loop continues.
  const run = async () => {
    begin(eligible.map((p) => p.id))
    for (const project of eligible) {
      update(project.id, { status: 'running' })
      try {
        const result = await gitApi.setup(project.id)
        update(project.id, {
          status: result.install.ok ? 'done' : 'failed',
          cloned: result.cloned,
          installOk: result.install.ok,
        })
      } catch (err) {
        update(project.id, { status: 'failed', error: (err as Error).message })
      }
      queryClient.invalidateQueries({ queryKey: ['gitStatus', project.id] })
      queryClient.invalidateQueries({ queryKey: ['project', project.id] })
    }
    finish()
  }

  return { run, reset, running, progress, projects: eligible }
}
