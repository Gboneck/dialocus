import { useState } from 'react'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from './ui/dialog.js'
import { useSetUpThisMachine } from './setup-machine.js'
import type { ProjectSetupProgress } from './setup-machine.js'

/**
 * Global "Set up this machine" (T-078) — the closest thing to the one-button ask:
 * clone + install every project that has a remote on record, with per-project
 * progress. Lives in Global Settings, the cross-entity surface (FRONTEND.md: the
 * dashboard is the one view allowed to cross entities). Confirmed first because it
 * clones and installs many repos.
 */
export function SetUpThisMachineSection() {
  const { run, running, progress, projects } = useSetUpThisMachine()
  const [confirmOpen, setConfirmOpen] = useState(false)

  return (
    <section className="mt-10">
      <h2 className="text-base font-medium text-white mb-1">Set up this machine</h2>
      <p className="text-sm text-gray-400 mb-4">
        Clone and install dependencies for every project with a recorded git remote, so they can run
        on this host. Already-present projects are re-installed.
      </p>

      {projects.length === 0 ? (
        <p className="text-sm text-gray-500">No projects have a git remote on record yet.</p>
      ) : (
        <>
          <button
            onClick={() => setConfirmOpen(true)}
            disabled={running}
            className="text-sm border border-gray-600 text-gray-300 rounded px-4 py-1.5 hover:bg-gray-700/50 disabled:opacity-50"
          >
            {running ? 'Setting up…' : `Set up ${projects.length} project${projects.length !== 1 ? 's' : ''}`}
          </button>

          {Object.keys(progress).length > 0 && (
            <ul className="mt-4 space-y-1">
              {projects.map((project) => (
                <li key={project.id} className="flex items-baseline gap-2 text-sm">
                  <span className="text-gray-300">{project.name}</span>
                  <ProgressLabel progress={progress[project.id]} />
                </li>
              ))}
            </ul>
          )}
        </>
      )}

      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Set up this machine</DialogTitle>
            <DialogDescription>
              This clones and installs dependencies for {projects.length} project
              {projects.length !== 1 ? 's' : ''}. It can take a while. Continue?
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <button
              onClick={() => setConfirmOpen(false)}
              className="px-3 py-1.5 text-sm rounded border border-gray-600 text-gray-300 hover:bg-gray-700"
            >
              Cancel
            </button>
            <button
              onClick={() => {
                setConfirmOpen(false)
                run()
              }}
              className="px-3 py-1.5 text-sm rounded bg-blue-600 hover:bg-blue-500 text-white"
            >
              Set up
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}

// One project's status in the fan-out. Failed setups show their error verbatim;
// a done-but-partial install (cloned but a subpackage failed) reads as 'failed'
// from the orchestration's view, so the error/installOk fields carry the nuance.
function ProgressLabel({ progress }: { progress?: ProjectSetupProgress }) {
  if (!progress || progress.status === 'queued') return <span className="text-gray-500">queued</span>
  if (progress.status === 'running') return <span className="text-yellow-400">setting up…</span>
  if (progress.status === 'done') {
    return <span className="text-green-400">done{progress.cloned ? ' · cloned' : ' · already present'}</span>
  }
  // failed
  return (
    <span className="text-red-400">
      {progress.error ? `failed · ${progress.error}` : 'install failed — see the project’s This-machine panel'}
    </span>
  )
}
