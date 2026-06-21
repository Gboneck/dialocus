import type { Proposal } from '@dialocus/shared'

// Pure decision logic behind `useGenerateNextSteps`. Kept free of React/DOM so the
// interesting behavior — which refill outcomes announce themselves, and which
// errors are benign — is unit-testable on its own (see the sibling .test.ts).

// `refill` returns 409 when a generation is already in flight (the server's
// per-project `proposalsBusy` lock) and 400 when Next Steps was disabled after a
// proposal was promoted. Neither is a real failure: the in-flight call still tops
// the pool up, or the feature is simply off. Swallow both — never surface to the
// user, never notify.
export function isBenignRefillError(error: unknown): boolean {
  const status = (error as { status?: number } | null)?.status
  return status === 409 || status === 400
}

// Build the one-per-generation notification for a successful refill, or null when
// there is nothing to announce (the pool was already full, so the server generated
// nothing). The new step is named only when the diff against the pre-refill pool is
// unambiguous (exactly one new proposal); otherwise we fall back to the count form.
export function buildProposalNotification({
  generated,
  proposals,
  priorIds,
  projectId,
  projectName,
}: {
  generated: number
  proposals: Proposal[]
  priorIds: Set<string>
  projectId: string
  projectName: string
}): { title: string; body: string; tag: string } | null {
  if (generated < 1) return null

  const newProposals = proposals.filter((proposal) => !priorIds.has(proposal.id))
  const body =
    generated === 1 && newProposals.length === 1
      ? `New next step for "${projectName}": ${newProposals[0].title}`
      : `${generated} new next steps for "${projectName}"`

  // Tag per-project so repeated generations replace rather than stack (mirrors the
  // per-thread tag used by turn-complete notifications).
  return { title: 'Dialocus', body, tag: `proposals-${projectId}` }
}
