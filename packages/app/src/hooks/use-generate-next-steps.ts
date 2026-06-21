import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { Project, Proposal } from '@dialocus/shared'
import { proposalsApi } from '../api.js'
import { useTurnNotification } from './use-turn-notification.js'
import { buildProposalNotification, isBenignRefillError } from './generate-next-steps.js'

interface UseGenerateNextStepsResult {
  // Trigger a refill cycle (tops the pool back toward MAX_PROPOSALS). Safe to call
  // when already full — the server no-ops (generated: 0) and no notification fires.
  generate: () => void
  // For the manual "Generate proposals" button's spinner / disabled state.
  isGenerating: boolean
  // Non-benign errors only (real generation failures); benign 409/400 are swallowed.
  error: Error | null
}

/**
 * The single owner of "generate next steps and announce the result." Wraps the
 * idempotent `proposals/refill` endpoint and raises a foreground notification when
 * the refill actually produced something. Shared by all three call sites — the
 * manual button, dismiss, and draft-ticket — so they behave identically.
 *
 * `refill` is fire-and-forget for the auto paths: if generation genuinely fails the
 * pool simply stays below MAX_PROPOSALS and the next action heals it. So benign
 * outcomes (409 already-in-flight, 400 feature-disabled) are swallowed, and only
 * real failures surface via `error` for the manual button to display.
 */
export function useGenerateNextSteps(projectId: string): UseGenerateNextStepsResult {
  const queryClient = useQueryClient()
  const { notifyIfBackgrounded } = useTurnNotification()

  const mutation = useMutation({
    mutationFn: async () => {
      // Capture the pool *before* refilling so onSuccess can name the single new
      // step by diffing ids. Read from cache (already populated at every call site).
      const prior = queryClient.getQueryData<{ proposals: Proposal[] }>(['proposals', projectId])
      const priorIds = new Set((prior?.proposals ?? []).map((proposal) => proposal.id))
      const result = await proposalsApi.refill(projectId)
      return { result, priorIds }
    },
    onSuccess: ({ result, priorIds }) => {
      // Cache reflects the new pool regardless of whether anything was generated.
      queryClient.invalidateQueries({ queryKey: ['proposals', projectId] })

      const project = queryClient.getQueryData<Project>(['project', projectId])
      const notification = buildProposalNotification({
        generated: result.generated,
        proposals: result.proposals,
        priorIds,
        projectId,
        projectName: project?.name ?? 'this project',
      })
      // No-ops when generated === 0 (null) or the tab is focused / permission absent.
      if (notification) notifyIfBackgrounded(notification)
    },
    onError: (error) => {
      // 409 (already in flight) and 400 (feature disabled) are expected, not bugs.
      if (isBenignRefillError(error)) console.debug('proposals refill no-op:', error)
    },
  })

  return {
    generate: () => mutation.mutate(),
    isGenerating: mutation.isPending,
    // Swallow benign errors so the manual button never shows a scary message for a
    // racing no-op; only real failures reach the UI.
    error: isBenignRefillError(mutation.error) ? null : (mutation.error as Error | null),
  }
}
