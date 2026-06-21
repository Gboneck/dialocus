import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import type { Proposal } from '@dialocus/shared'
import { projectsApi, proposalsApi } from '../api.js'
import { useGenerateNextSteps } from '../hooks/use-generate-next-steps.js'

const MAX_PROPOSALS = 3

export function NextStepsSettings({ projectId }: { projectId: string }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()

  const { data: project } = useQuery({
    queryKey: ['project', projectId],
    queryFn: () => projectsApi.get(projectId),
  })
  const enabled = project?.nextStepsEnabled === true

  const toggleMutation = useMutation({
    mutationFn: (nextStepsEnabled: boolean) => projectsApi.update(projectId, { nextStepsEnabled }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['project', projectId] })
      queryClient.invalidateQueries({ queryKey: ['projects'] })
    },
  })

  const { data: proposalsData } = useQuery({
    queryKey: ['proposals', projectId],
    queryFn: () => proposalsApi.list(projectId),
    enabled,
  })
  const proposals = proposalsData?.proposals ?? []
  const atCapacity = proposals.length >= MAX_PROPOSALS

  // Single owner of refill+notify. The manual button drives it directly; dismiss
  // calls generate() to immediately regenerate the slot it just freed.
  const { generate, isGenerating, error: generateError } = useGenerateNextSteps(projectId)

  const promoteMutation = useMutation({
    mutationFn: (proposalId: string) => proposalsApi.promote(projectId, proposalId),
    onSuccess: ({ thread }) => {
      queryClient.invalidateQueries({ queryKey: ['proposals', projectId] })
      queryClient.invalidateQueries({ queryKey: ['threads', projectId] })
      navigate({
        to: '/projects/$projectId/threads/$threadId',
        params: { projectId, threadId: thread.id },
      })
    },
  })

  const dismissMutation = useMutation({
    mutationFn: (proposalId: string) => proposalsApi.dismiss(projectId, proposalId),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['proposals', projectId] })
      // Dismiss freed a slot → refill back toward capacity (and announce it).
      generate()
    },
  })

  return (
    <div className="space-y-8">
      {/* Enable toggle + one-line explanation */}
      <div className="flex items-start justify-between gap-6">
        <div>
          <h3 className="text-sm font-medium text-white">Next Steps</h3>
          <p className="text-sm text-gray-400 mt-1">
            An agent studies the project and proposes up to {MAX_PROPOSALS} concrete next steps.
            Promote one to open a discussion, then draft it into a ticket.
          </p>
        </div>
        <Toggle
          checked={enabled}
          disabled={toggleMutation.isPending}
          onChange={(next) => toggleMutation.mutate(next)}
        />
      </div>

      {enabled && (
        <div className="space-y-6">
          {/* Generate */}
          <div className="space-y-1">
            <div className="flex items-center gap-3">
              <button
                onClick={() => generate()}
                disabled={isGenerating || atCapacity}
                className="px-3 py-1.5 text-sm border border-gray-600 text-gray-300 rounded hover:border-gray-400 hover:text-white disabled:opacity-50 transition-colors"
              >
                {isGenerating ? 'Generating…' : 'Generate proposals'}
              </button>
              {atCapacity && (
                <span className="text-xs text-gray-500">At capacity ({MAX_PROPOSALS})</span>
              )}
            </div>
            {generateError && <p className="text-sm text-red-400">{generateError.message}</p>}
          </div>

          {/* Proposals list — sections separated by whitespace, not cards */}
          {proposals.length === 0 ? (
            <p className="text-sm text-gray-500">
              No proposals yet. Click “Generate proposals” to have an agent suggest next steps.
            </p>
          ) : (
            <div className="space-y-8">
              {proposals.map((proposal) => (
                <ProposalSection
                  key={proposal.id}
                  proposal={proposal}
                  onPromote={() => promoteMutation.mutate(proposal.id)}
                  onDismiss={() => dismissMutation.mutate(proposal.id)}
                  promoting={promoteMutation.isPending && promoteMutation.variables === proposal.id}
                  dismissing={dismissMutation.isPending && dismissMutation.variables === proposal.id}
                  onOpenThread={() =>
                    proposal.threadId &&
                    navigate({
                      to: '/projects/$projectId/threads/$threadId',
                      params: { projectId, threadId: proposal.threadId },
                    })
                  }
                />
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

function ProposalSection({
  proposal,
  onPromote,
  onDismiss,
  onOpenThread,
  promoting,
  dismissing,
}: {
  proposal: Proposal
  onPromote: () => void
  onDismiss: () => void
  onOpenThread: () => void
  promoting: boolean
  dismissing: boolean
}) {
  return (
    <div className="space-y-2">
      <h4 className="text-base font-medium text-white">{proposal.title}</h4>
      <p className="text-sm text-gray-400 whitespace-pre-wrap">{proposal.body}</p>
      <div className="flex items-center gap-3 pt-1">
        {proposal.status === 'proposed' ? (
          <>
            <button
              onClick={onPromote}
              disabled={promoting}
              className="px-3 py-1.5 text-sm border border-gray-600 text-gray-300 rounded hover:border-gray-400 hover:text-white disabled:opacity-50 transition-colors"
            >
              {promoting ? 'Promoting…' : 'Promote'}
            </button>
            <button
              onClick={onDismiss}
              disabled={dismissing}
              className="px-3 py-1.5 text-sm text-gray-400 hover:text-white disabled:opacity-50 transition-colors"
            >
              {dismissing ? 'Dismissing…' : 'Dismiss'}
            </button>
          </>
        ) : (
          <>
            <span className="text-xs text-blue-400">In discussion</span>
            <button
              onClick={onOpenThread}
              className="px-3 py-1.5 text-sm border border-gray-600 text-gray-300 rounded hover:border-gray-400 hover:text-white transition-colors"
            >
              Open thread
            </button>
            <button
              onClick={onDismiss}
              disabled={dismissing}
              className="px-3 py-1.5 text-sm text-gray-400 hover:text-white disabled:opacity-50 transition-colors"
            >
              {dismissing ? 'Dismissing…' : 'Dismiss'}
            </button>
          </>
        )}
      </div>
    </div>
  )
}

// Accessible on/off toggle. The codebase has no shadcn Switch and only ships a
// dialog primitive, so this is a small role="switch" button styled with Tailwind.
function Toggle({
  checked,
  disabled,
  onChange,
}: {
  checked: boolean
  disabled?: boolean
  onChange: (next: boolean) => void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      onClick={() => onChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors disabled:opacity-50 ${
        checked ? 'bg-blue-600' : 'bg-gray-600'
      }`}
    >
      <span
        className={`inline-block h-5 w-5 transform rounded-full bg-white transition-transform ${
          checked ? 'translate-x-5' : 'translate-x-0.5'
        }`}
      />
    </button>
  )
}
