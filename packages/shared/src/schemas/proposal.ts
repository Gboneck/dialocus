import { z } from 'zod'

// A "Next Steps" proposal: an agent-generated suggestion for improving a project.
// Stored as a markdown file in the project's docs/proposals/ (one file per
// proposal); this schema is the source of truth for the API response shape.
export const ProposalSchema = z.object({
  id: z.string().uuid(),
  title: z.string(),
  status: z.enum(['proposed', 'promoted']),
  threadId: z.string().uuid().nullable(),
  createdAt: z.string().datetime(),
  body: z.string(),
})

export type Proposal = z.infer<typeof ProposalSchema>
