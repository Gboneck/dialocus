import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { gitApi } from '../api.js'
import type { InstallDepsResult } from '../api.js'

/**
 * "This machine" — the multi-device setup panel (T-071, extended T-078). When the
 * project's resolved directory is absent on this host it offers "Set up on this
 * machine" = clone (from the stored owner/repo) then install dependencies; when
 * present it shows branch + dirty/ahead/behind and offers a non-destructive
 * `--ff-only` Pull plus a re-runnable "Install dependencies". Git's own error and
 * each install location's stderr are surfaced verbatim because they're the
 * actionable thing (diverged tree, auth, a subpackage that failed to install).
 */
export function ThisMachineSettings({ projectId }: { projectId: string }) {
  const queryClient = useQueryClient()

  const { data: status, isLoading } = useQuery({
    queryKey: ['gitStatus', projectId],
    queryFn: () => gitApi.status(projectId),
  })

  // A successful setup/install/pull changes what the rest of Settings can do (docs,
  // tickets, server all read the now-present directory), so invalidate the project
  // query too — not just our own status.
  const onLocalChange = () => {
    queryClient.invalidateQueries({ queryKey: ['gitStatus', projectId] })
    queryClient.invalidateQueries({ queryKey: ['project', projectId] })
  }

  const setupMutation = useMutation({
    mutationFn: () => gitApi.setup(projectId),
    onSuccess: onLocalChange,
  })

  const installMutation = useMutation({
    mutationFn: () => gitApi.install(projectId),
    onSuccess: onLocalChange,
  })

  const pullMutation = useMutation({
    mutationFn: () => gitApi.pull(projectId),
    onSuccess: onLocalChange,
  })

  return (
    <div>
      <label className="block text-sm font-medium text-gray-300 mb-1">This machine</label>

      {isLoading || !status ? (
        <p className="text-sm text-gray-500">Checking local checkout…</p>
      ) : status.exists && !status.isRepo ? (
        // Dir is present but not a git repo — an unusual state we don't auto-resolve
        // (cloning would clobber/conflict). Surface it; let the user sort it out.
        <p className="text-sm text-gray-400">
          The directory <span className="font-mono text-gray-500">{status.resolvedDirectory}</span> exists on this
          machine but is not a git repository.
        </p>
      ) : !status.exists ? (
        // No checkout on this host → offer to set it up (clone + install).
        <div className="space-y-2">
          <p className="text-sm text-gray-400">This project has no checkout on this machine.</p>
          {status.githubRepo ? (
            <>
              <p className="text-xs text-gray-500">
                Clone <span className="font-mono text-gray-400">{status.githubRepo}</span> into{' '}
                <span className="font-mono text-gray-400">{status.resolvedDirectory}</span> and install its
                dependencies.
              </p>
              <button
                onClick={() => setupMutation.mutate()}
                disabled={setupMutation.isPending}
                className="px-3 py-1.5 text-sm border border-gray-600 text-gray-300 rounded hover:border-gray-400 hover:text-white disabled:opacity-50 transition-colors"
              >
                {setupMutation.isPending ? 'Setting up…' : 'Set up on this machine'}
              </button>
              {setupMutation.isError && (
                <p className="text-sm text-red-400 whitespace-pre-wrap">{(setupMutation.error as Error).message}</p>
              )}
              {setupMutation.isSuccess && <InstallResults install={setupMutation.data.install} />}
            </>
          ) : (
            <p className="text-xs text-gray-500">
              No git remote on record — open this project on the machine that has it to record one.
            </p>
          )}
        </div>
      ) : (
        // Checkout present → show state + offer a non-destructive pull and a
        // re-runnable dependency install.
        <div className="space-y-2">
          <p className="text-sm text-gray-400">
            On branch <span className="font-mono text-gray-200">{status.branch ?? 'unknown'}</span>
            {status.dirty && <span className="text-yellow-400"> · uncommitted changes</span>}
            {status.behind ? <span className="text-blue-400"> · {status.behind} behind</span> : null}
            {status.ahead ? <span className="text-blue-400"> · {status.ahead} ahead</span> : null}
            {!status.dirty && !status.behind && !status.ahead && <span className="text-green-400"> · up to date</span>}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => pullMutation.mutate()}
              disabled={pullMutation.isPending}
              className="px-3 py-1.5 text-sm text-gray-300 rounded hover:bg-gray-700 hover:text-white disabled:opacity-50 transition-colors"
            >
              {pullMutation.isPending ? 'Pulling…' : 'Pull latest'}
            </button>
            <button
              onClick={() => installMutation.mutate()}
              disabled={installMutation.isPending}
              className="px-3 py-1.5 text-sm border border-gray-600 text-gray-300 rounded hover:border-gray-400 hover:text-white disabled:opacity-50 transition-colors"
            >
              {installMutation.isPending ? 'Installing…' : 'Install dependencies'}
            </button>
          </div>
          {pullMutation.isSuccess && <p className="text-sm text-green-400">Pulled latest</p>}
          {pullMutation.isError && (
            <p className="text-sm text-red-400 whitespace-pre-wrap">{(pullMutation.error as Error).message}</p>
          )}
          {installMutation.isError && (
            <p className="text-sm text-red-400 whitespace-pre-wrap">{(installMutation.error as Error).message}</p>
          )}
          {installMutation.isSuccess && <InstallResults install={installMutation.data.install} />}
        </div>
      )}
    </div>
  )
}

// Per-location install outcome — a row per install (repo root + any out-of-workspace
// subpackage) so a partial success (root ok, one subpackage failed) is visible, with
// the package manager's stderr surfaced verbatim on failure.
function InstallResults({ install }: { install: InstallDepsResult }) {
  return (
    <div className="space-y-1 pt-1">
      <p className={`text-sm ${install.ok ? 'text-green-400' : 'text-yellow-400'}`}>
        {install.ok ? 'Dependencies installed' : 'Dependencies installed with errors'}
      </p>
      {install.locations.map((location) => (
        <div key={location.dir} className="text-xs">
          <span className={location.ok ? 'text-gray-400' : 'text-red-400'}>
            {location.ok ? '✓' : '✕'} {location.relDir || 'repo root'}{' '}
            <span className="text-gray-600">({location.packageManager})</span>
          </span>
          {!location.ok && location.error && (
            <pre className="text-red-400 whitespace-pre-wrap mt-0.5">{location.error}</pre>
          )}
        </div>
      ))}
    </div>
  )
}
