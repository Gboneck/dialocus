import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { gitApi } from '../api.js'

/**
 * "This machine" — the multi-device setup panel (T-071). When the project's
 * resolved directory is absent on this host it offers Clone (from the stored
 * owner/repo); when present it shows branch + dirty/ahead/behind and offers a
 * non-destructive `--ff-only` Pull. Git's own error message is surfaced verbatim
 * because it's the actionable thing (diverged tree, auth, …).
 */
export function ThisMachineSettings({ projectId }: { projectId: string }) {
  const queryClient = useQueryClient()

  const { data: status, isLoading } = useQuery({
    queryKey: ['gitStatus', projectId],
    queryFn: () => gitApi.status(projectId),
  })

  // A successful clone/pull changes what the rest of Settings can do (docs,
  // tickets, server all read the now-present directory), so invalidate the project
  // query too — not just our own status.
  const onLocalChange = () => {
    queryClient.invalidateQueries({ queryKey: ['gitStatus', projectId] })
    queryClient.invalidateQueries({ queryKey: ['project', projectId] })
  }

  const cloneMutation = useMutation({
    mutationFn: () => gitApi.clone(projectId),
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
        // No checkout on this host → offer to clone from the stored remote.
        <div className="space-y-2">
          <p className="text-sm text-gray-400">This project has no checkout on this machine.</p>
          {status.githubRepo ? (
            <>
              <p className="text-xs text-gray-500">
                Clone <span className="font-mono text-gray-400">{status.githubRepo}</span> into{' '}
                <span className="font-mono text-gray-400">{status.resolvedDirectory}</span>.
              </p>
              <button
                onClick={() => cloneMutation.mutate()}
                disabled={cloneMutation.isPending}
                className="px-3 py-1.5 text-sm border border-gray-600 text-gray-300 rounded hover:border-gray-400 hover:text-white disabled:opacity-50 transition-colors"
              >
                {cloneMutation.isPending ? 'Cloning…' : 'Clone'}
              </button>
              {cloneMutation.isError && (
                <p className="text-sm text-red-400 whitespace-pre-wrap">{(cloneMutation.error as Error).message}</p>
              )}
            </>
          ) : (
            <p className="text-xs text-gray-500">
              No git remote on record — open this project on the machine that has it to record one.
            </p>
          )}
        </div>
      ) : (
        // Checkout present → show state + offer a non-destructive pull.
        <div className="space-y-2">
          <p className="text-sm text-gray-400">
            On branch <span className="font-mono text-gray-200">{status.branch ?? 'unknown'}</span>
            {status.dirty && <span className="text-yellow-400"> · uncommitted changes</span>}
            {status.behind ? <span className="text-blue-400"> · {status.behind} behind</span> : null}
            {status.ahead ? <span className="text-blue-400"> · {status.ahead} ahead</span> : null}
            {!status.dirty && !status.behind && !status.ahead && <span className="text-green-400"> · up to date</span>}
          </p>
          <button
            onClick={() => pullMutation.mutate()}
            disabled={pullMutation.isPending}
            className="px-3 py-1.5 text-sm text-gray-300 rounded hover:bg-gray-700 hover:text-white disabled:opacity-50 transition-colors"
          >
            {pullMutation.isPending ? 'Pulling…' : 'Pull latest'}
          </button>
          {pullMutation.isSuccess && <p className="text-sm text-green-400">Pulled latest</p>}
          {pullMutation.isError && (
            <p className="text-sm text-red-400 whitespace-pre-wrap">{(pullMutation.error as Error).message}</p>
          )}
        </div>
      )}
    </div>
  )
}
