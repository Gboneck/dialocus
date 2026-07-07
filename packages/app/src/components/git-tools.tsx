import { useState } from 'react'
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { gitApi } from '../api.js'

/**
 * Git tab (T-087) — the one place for everyday git on a project's checkout:
 * status, a colored diff of uncommitted changes, commit & push, and pull. This
 * does NOT handle machine setup (clone/install) — that stays in Overview → This
 * machine; when there's no checkout here we point the user there and show nothing
 * else. Git's own stderr is surfaced verbatim everywhere it can fail (rejected
 * push, missing identity, diverged tree) because that's the actionable message.
 */
export function GitTools({ projectId }: { projectId: string }) {
  const queryClient = useQueryClient()
  const [showDiff, setShowDiff] = useState(false)
  const [message, setMessage] = useState('')

  const { data: status, isLoading } = useQuery({
    queryKey: ['gitStatus', projectId],
    queryFn: () => gitApi.status(projectId),
  })

  // Diff is lazy — only fetched once the user expands "View changes", same as the
  // dev-server logs modal gates its query on being open.
  const { data: diff, isFetching: diffFetching, refetch: refetchDiff } = useQuery({
    queryKey: ['gitDiff', projectId],
    queryFn: () => gitApi.diff(projectId),
    enabled: showDiff,
  })

  // A successful commit & push changes the tree the rest of Settings reads (docs,
  // tickets, status), so invalidate the project query too — matching
  // ThisMachineSettings' onLocalChange — plus our own status and diff.
  const refreshAfterChange = () => {
    queryClient.invalidateQueries({ queryKey: ['gitStatus', projectId] })
    queryClient.invalidateQueries({ queryKey: ['gitDiff', projectId] })
    queryClient.invalidateQueries({ queryKey: ['project', projectId] })
  }

  const commitPushMutation = useMutation({
    mutationFn: () => gitApi.commitPush(projectId, message.trim()),
    onSuccess: () => {
      setMessage('')
      refreshAfterChange()
    },
  })

  const pullMutation = useMutation({
    mutationFn: () => gitApi.pull(projectId),
    onSuccess: refreshAfterChange,
  })

  if (isLoading || !status) {
    return <p className="text-sm text-gray-500">Checking local checkout…</p>
  }

  // No checkout here → send the user to the machine-setup panel; don't duplicate
  // the clone/setup flow on this tab.
  if (!status.exists || !status.isRepo) {
    return (
      <p className="text-sm text-gray-400">
        No checkout on this machine — set it up under <span className="text-gray-200">Overview → This machine</span>.
      </p>
    )
  }

  const commitDisabled = !message.trim() || !status.dirty || commitPushMutation.isPending

  return (
    <div className="space-y-8">
      {/* Status line */}
      <p className="text-sm text-gray-400">
        On branch <span className="font-mono text-gray-200">{status.branch ?? 'unknown'}</span>
        {status.dirty && <span className="text-yellow-400"> · uncommitted changes</span>}
        {status.behind ? <span className="text-blue-400"> · {status.behind} behind</span> : null}
        {status.ahead ? <span className="text-blue-400"> · {status.ahead} ahead</span> : null}
        {!status.dirty && !status.behind && !status.ahead && <span className="text-green-400"> · up to date</span>}
      </p>

      {/* Diff viewer */}
      <div className="space-y-2">
        <div className="flex items-center gap-3">
          <button
            onClick={() => setShowDiff((v) => !v)}
            className="px-3 py-1.5 text-sm border border-gray-600 text-gray-300 rounded hover:border-gray-400 hover:text-white transition-colors"
          >
            {showDiff ? 'Hide changes' : 'View changes'}
          </button>
          {showDiff && (
            <button
              onClick={() => refetchDiff()}
              disabled={diffFetching}
              className="text-xs text-blue-400 hover:text-blue-300 disabled:opacity-50"
            >
              {diffFetching ? 'Refreshing…' : 'Refresh'}
            </button>
          )}
        </div>

        {showDiff && (
          diffFetching && !diff ? (
            <p className="text-sm text-gray-500">Loading diff…</p>
          ) : diff && (diff.diff.trim() || diff.untracked.length) ? (
            <div className="space-y-3">
              {diff.untracked.length > 0 && (
                <div>
                  <p className="text-xs font-medium text-gray-400 mb-1">Untracked files</p>
                  <ul className="text-xs font-mono text-gray-400 space-y-0.5">
                    {diff.untracked.map((file) => (
                      <li key={file}>{file}</li>
                    ))}
                  </ul>
                </div>
              )}
              {diff.diff.trim() && <DiffView diff={diff.diff} />}
            </div>
          ) : (
            <p className="text-sm text-gray-500">No uncommitted changes.</p>
          )
        )}
      </div>

      {/* Commit & push */}
      <div className="space-y-2">
        <label className="block text-sm font-medium text-gray-300">Commit message</label>
        <textarea
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          rows={3}
          placeholder="Describe what changed"
          className="w-full bg-gray-700 border border-gray-600 rounded px-3 py-2 text-sm text-white placeholder-gray-400 focus:outline-none focus:border-blue-500"
        />
        <div className="flex flex-wrap items-center gap-3">
          <button
            onClick={() => commitPushMutation.mutate()}
            disabled={commitDisabled}
            className="px-4 py-2 bg-blue-600 text-white rounded text-sm font-medium hover:bg-blue-500 disabled:opacity-50 transition-colors"
          >
            {commitPushMutation.isPending ? 'Committing & pushing…' : 'Commit & push'}
          </button>
          {commitPushMutation.isSuccess && <span className="text-sm text-green-400">Committed and pushed</span>}
        </div>
        {commitPushMutation.isError && (
          <p className="text-sm text-red-400 whitespace-pre-wrap">{(commitPushMutation.error as Error).message}</p>
        )}
      </div>

      {/* Pull */}
      <div className="space-y-2">
        <button
          onClick={() => pullMutation.mutate()}
          disabled={pullMutation.isPending}
          className="px-3 py-1.5 text-sm border border-gray-600 text-gray-300 rounded hover:border-gray-400 hover:text-white disabled:opacity-50 transition-colors"
        >
          {pullMutation.isPending ? 'Pulling…' : 'Pull latest'}
        </button>
        {pullMutation.isSuccess && <p className="text-sm text-green-400">Pulled latest</p>}
        {pullMutation.isError && (
          <p className="text-sm text-red-400 whitespace-pre-wrap">{(pullMutation.error as Error).message}</p>
        )}
      </div>
    </div>
  )
}

// Render a unified diff in a scrollable monospace block with per-line coloring:
// additions green, removals red, hunk headers cyan, everything else gray.
function DiffView({ diff }: { diff: string }) {
  const lines = diff.split('\n')
  return (
    <pre className="text-xs font-mono max-h-[50vh] overflow-y-auto bg-gray-900 rounded p-3 leading-relaxed">
      {lines.map((line, i) => {
        const color = line.startsWith('@@')
          ? 'text-cyan-400'
          : line.startsWith('+')
            ? 'text-green-400'
            : line.startsWith('-')
              ? 'text-red-400'
              : 'text-gray-400'
        return (
          <div key={i} className={`${color} whitespace-pre-wrap`}>
            {line || ' '}
          </div>
        )
      })}
    </pre>
  )
}
