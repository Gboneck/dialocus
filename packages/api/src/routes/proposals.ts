import type { FastifyInstance } from 'fastify'
import { v4 as uuid } from 'uuid'
import { readdir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Message } from '@dialocus/shared'
import { getDb } from '../db.js'
import { resolveProjectDir } from '../project-paths.js'
import {
  MAX_PROPOSALS,
  listProposals,
  readProposal,
  createProposals,
  setProposalStatus,
  deleteProposal,
} from '../proposals.js'
import { generateProposals, draftTicketFromProposal } from '../claude-runner.js'
import { getConfig } from './global-config.js'

// Resolve a project's working directory the per-machine way (slug + projectsRoot).
function projectDir(project: Record<string, unknown>): Promise<string> {
  return resolveProjectDir({ project })
}

async function proposalsDir(project: Record<string, unknown>): Promise<string> {
  return join(await projectDir(project), 'docs', 'proposals')
}

// Guard concurrent expensive operations (refill, draft-ticket) per project.
// Single-user app — an in-memory set is sufficient.
const proposalsBusy = new Set<string>()

// Format thread messages into the discussion text the drafting agent reads.
function formatDiscussion(messages: Message[]): string {
  return messages
    .map((m) => `${m.role === 'user' ? 'User' : 'Assistant'}: ${m.content}`)
    .join('\n\n')
}

// Scan docs/tickets/*.md for the highest T-NNN and return the next filename.
async function nextTicketFilename({ dir, title }: { dir: string; title: string }): Promise<string> {
  const ticketsDir = join(dir, 'docs', 'tickets')
  let max = 0
  try {
    for (const filename of await readdir(ticketsDir)) {
      const m = filename.match(/^T-(\d+)/)
      if (m) max = Math.max(max, parseInt(m[1], 10))
    }
  } catch {
    // no tickets dir yet — start at T-001
  }
  const num = String(max + 1).padStart(3, '0')
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50) || 'ticket'
  return `T-${num}-${slug}.md`
}

export function registerProposalRoutes({ app }: { app: FastifyInstance }): void {
  // List proposals (does not require the feature enabled — preserved proposals
  // remain visible when re-enabling).
  app.get('/api/projects/:id/proposals', async (req, reply) => {
    const { id } = req.params as { id: string }
    const project = await getDb().collection('projects').findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const proposals = await listProposals({ dir: await proposalsDir(project) })
    return { proposals }
  })

  // Idempotent generation cycle — tops the pool back up to MAX_PROPOSALS. This is
  // the unit a future scheduler calls; safe to invoke repeatedly.
  app.post('/api/projects/:id/proposals/refill', async (req, reply) => {
    const { id } = req.params as { id: string }
    const project = await getDb().collection('projects').findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    if (project.nextStepsEnabled !== true) {
      return reply.code(400).send({ error: 'Next Steps not enabled' })
    }

    const dir = await proposalsDir(project)
    const existing = await listProposals({ dir })
    const deficit = MAX_PROPOSALS - existing.length
    if (deficit <= 0) {
      return { generated: 0, proposals: existing }
    }

    if (proposalsBusy.has(id)) {
      return reply.code(409).send({ error: 'A proposal operation is already in progress' })
    }
    proposalsBusy.add(id)
    try {
      const config = await getConfig()
      const drafts = await generateProposals({
        cwd: await projectDir(project),
        deficit,
        existingTitles: existing.map((p) => p.title),
        model: config.proposalModel,
      })
      await createProposals({ dir, items: drafts })
      const proposals = await listProposals({ dir })
      return { generated: drafts.length, proposals }
    } catch (err) {
      return reply.code(500).send({ error: (err as Error).message })
    } finally {
      proposalsBusy.delete(id)
    }
  })

  // Promote a proposal into a tech-lead discussion thread.
  app.post('/api/projects/:id/proposals/:proposalId/promote', async (req, reply) => {
    const { id, proposalId } = req.params as { id: string; proposalId: string }
    const project = await getDb().collection('projects').findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const dir = await proposalsDir(project)
    const proposal = await readProposal({ dir, id: proposalId })
    if (!proposal) return reply.code(404).send({ error: 'Proposal not found' })

    const threads = getDb().collection('threads')

    // Already promoted — return its existing thread.
    if (proposal.status === 'promoted' && proposal.threadId) {
      const existingThread = await threads.findOne({ id: proposal.threadId })
      if (existingThread) {
        const { _id, ...t } = existingThread
        return { thread: t }
      }
    }

    const now = new Date().toISOString()
    const seedMessage: Message = {
      role: 'user',
      content: `I'd like to discuss this proposed next step and refine it into a ticket.

## ${proposal.title}

${proposal.body}

The goal of this conversation is to refine this proposal into a concrete ticket. Let's discuss the scope, edge cases, and approach.`,
      timestamp: now,
    }

    const thread = {
      id: uuid(),
      projectId: id,
      mode: 'tech-lead' as const,
      title: proposal.title,
      claudeSessionId: null,
      proposalId: proposal.id,
      messages: [seedMessage],
      createdAt: now,
      updatedAt: now,
    }
    await threads.insertOne(thread)

    await setProposalStatus({ dir, id: proposalId, status: 'promoted', threadId: thread.id })

    return { thread }
  })

  // Draft a ticket from a promoted proposal's discussion, then remove the proposal.
  app.post('/api/projects/:id/proposals/:proposalId/draft-ticket', async (req, reply) => {
    const { id, proposalId } = req.params as { id: string; proposalId: string }
    const project = await getDb().collection('projects').findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const dir = await proposalsDir(project)
    const proposal = await readProposal({ dir, id: proposalId })
    if (!proposal) return reply.code(404).send({ error: 'Proposal not found' })
    if (proposal.status !== 'promoted' || !proposal.threadId) {
      return reply.code(400).send({ error: 'Proposal must be promoted before drafting a ticket' })
    }

    if (proposalsBusy.has(id)) {
      return reply.code(409).send({ error: 'A proposal operation is already in progress' })
    }
    proposalsBusy.add(id)
    try {
      const threads = getDb().collection('threads')
      const thread = await threads.findOne({ id: proposal.threadId })
      const discussion = formatDiscussion((thread?.messages ?? []) as Message[])

      const workingDir = await projectDir(project)
      const ticketFilename = await nextTicketFilename({ dir: workingDir, title: proposal.title })

      const config = await getConfig()
      await draftTicketFromProposal({
        cwd: workingDir,
        proposal: { title: proposal.title, body: proposal.body },
        discussion,
        ticketFilename,
        model: config.draftTicketModel,
      })

      // Verify the agent actually created the ticket before removing the proposal.
      const ticketsDir = join(workingDir, 'docs', 'tickets')
      const ticketExists = (await readdir(ticketsDir).catch((): string[] => [])).includes(ticketFilename)
      if (!ticketExists) {
        return reply.code(500).send({ error: 'Ticket file was not created' })
      }

      await deleteProposal({ dir, id: proposalId })
      await threads.updateOne({ id: proposal.threadId }, { $set: { proposalId: null } })

      return { ticketFilename }
    } catch (err) {
      return reply.code(500).send({ error: (err as Error).message })
    } finally {
      proposalsBusy.delete(id)
    }
  })

  // Dismiss a proposal — delete the file (freeing a slot for refill). If it was
  // promoted, clear the link on its thread but leave the thread intact.
  app.delete('/api/projects/:id/proposals/:proposalId', async (req, reply) => {
    const { id, proposalId } = req.params as { id: string; proposalId: string }
    const project = await getDb().collection('projects').findOne({ id })
    if (!project) return reply.code(404).send({ error: 'Project not found' })

    const dir = await proposalsDir(project)
    const proposal = await readProposal({ dir, id: proposalId })
    if (!proposal) return reply.code(404).send({ error: 'Proposal not found' })

    await deleteProposal({ dir, id: proposalId })
    if (proposal.status === 'promoted' && proposal.threadId) {
      await getDb().collection('threads').updateOne(
        { id: proposal.threadId },
        { $set: { proposalId: null } },
      )
    }

    return reply.code(204).send()
  })
}
