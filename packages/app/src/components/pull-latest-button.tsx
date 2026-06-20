import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { gitApi } from '../api.js'

/**
 * "Pull latest" surfaced on the project dashboard header (T-078), not only buried
 * in Settings → This machine. Reuses the non-destructive `--ff-only` pull: a
 * diverged/dirty tree fails with git's message, shown verbatim. Renders nothing
 * until we know there's a checkout to pull (no repo → the This-machine panel owns
 * the clone/setup flow).
 */
export function PullLatestButton({ projectId }: { projectId: string }) {
  const queryClient = useQueryClient()

  const { data: status } = useQuery({
    queryKey: ['gitStatus', projectId],
    queryFn: () => gitApi.status(projectId),
  })

  const pullMutation = useMutation({
    mutationFn: () => gitApi.pull(projectId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['gitStatus', projectId] })
      queryClient.invalidateQueries({ queryKey: ['project', projectId] })
    },
  })

  if (!status?.isRepo) return null

  return (
    <div className="flex items-center gap-2">
      <button
        onClick={() => pullMutation.mutate()}
        disabled={pullMutation.isPending}
        className="px-3 py-1.5 text-sm text-gray-300 rounded hover:bg-gray-700 hover:text-white disabled:opacity-50 transition-colors"
      >
        {pullMutation.isPending ? 'Pulling…' : 'Pull latest'}
      </button>
      {pullMutation.isSuccess && <span className="text-sm text-green-400">Pulled latest</span>}
      {pullMutation.isError && (
        <span className="text-sm text-red-400 whitespace-pre-wrap">{(pullMutation.error as Error).message}</span>
      )}
    </div>
  )
}
