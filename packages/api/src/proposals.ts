import { readdir, readFile, writeFile, mkdir, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import { v4 as uuid } from 'uuid'
import type { Proposal } from '@dialocus/shared'

// The hard cap on how many proposals a project may hold at once. The refill
// cycle only ever tops the pool back up to this number — it never exceeds it.
// Single source of truth for the cap (route + UI both read it from here).
export const MAX_PROPOSALS = 3

// One markdown file per proposal lives in docs/proposals/. The folder IS the
// list — there is no queue file. Each file is a tiny single-line frontmatter
// block followed by a rationale/scope body. We hand-roll the parser on purpose
// (the format is trivial) and deliberately avoid a YAML dependency.

// What createProposals receives — the agent-authored content. id/createdAt/status
// are assigned here, never by the agent, so they're reliable.
export interface ProposalDraft {
  title: string
  rationale: string
  scope: string
}

function slugify(title: string): string {
  return title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'proposal'
}

function buildBody({ rationale, scope }: { rationale: string; scope: string }): string {
  return `## Rationale\n${rationale.trim()}\n\n## Suggested scope\n${scope.trim()}\n`
}

function serialize(p: Omit<Proposal, never>): string {
  return [
    '---',
    `id: ${p.id}`,
    `title: ${p.title}`,
    `status: ${p.status}`,
    `threadId: ${p.threadId ?? ''}`,
    `createdAt: ${p.createdAt}`,
    '---',
    '',
    p.body,
  ].join('\n')
}

// Parse a proposal file into its frontmatter fields + body. Frontmatter values
// are single-line: everything after the first `: ` on the line (so titles may
// contain `:`). A bare `key:` (e.g. an empty threadId) parses to an empty value.
function parse(content: string): { fields: Record<string, string>; body: string } {
  const fmStart = content.indexOf('---')
  const fmEnd = content.indexOf('\n---', fmStart + 3)
  if (fmStart !== 0 || fmEnd === -1) {
    return { fields: {}, body: content.trim() }
  }
  const fmBlock = content.slice(fmStart + 3, fmEnd)
  const body = content.slice(fmEnd + 4).replace(/^\n+/, '')

  const fields: Record<string, string> = {}
  for (const line of fmBlock.split('\n')) {
    if (!line.trim()) continue
    const sep = line.indexOf(': ')
    if (sep === -1) {
      fields[line.replace(/:\s*$/, '').trim()] = ''
    } else {
      fields[line.slice(0, sep).trim()] = line.slice(sep + 2).trim()
    }
  }
  return { fields, body: body.trim() }
}

function toProposal(fields: Record<string, string>, body: string): Proposal | null {
  if (!fields.id || !fields.title) return null
  const status = fields.status === 'promoted' ? 'promoted' : 'proposed'
  return {
    id: fields.id,
    title: fields.title,
    status,
    threadId: fields.threadId ? fields.threadId : null,
    createdAt: fields.createdAt,
    body,
  }
}

async function readAll(dir: string): Promise<{ filename: string; proposal: Proposal }[]> {
  let entries: string[]
  try {
    entries = await readdir(dir)
  } catch {
    return [] // directory doesn't exist yet — no proposals
  }
  const files = entries.filter((f) => f.endsWith('.md'))
  const out: { filename: string; proposal: Proposal }[] = []
  for (const filename of files) {
    try {
      const content = await readFile(join(dir, filename), 'utf-8')
      const { fields, body } = parse(content)
      const proposal = toProposal(fields, body)
      if (proposal) out.push({ filename, proposal })
    } catch {
      // unreadable file — skip
    }
  }
  return out
}

export async function listProposals({ dir }: { dir: string }): Promise<Proposal[]> {
  const all = await readAll(dir)
  return all
    .map((e) => e.proposal)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}

export async function readProposal({ dir, id }: { dir: string; id: string }): Promise<Proposal | null> {
  const all = await readAll(dir)
  return all.find((e) => e.proposal.id === id)?.proposal ?? null
}

export async function createProposals({ dir, items }: { dir: string; items: ProposalDraft[] }): Promise<Proposal[]> {
  await mkdir(dir, { recursive: true })
  const existing = new Set((await readdir(dir)).filter((f) => f.endsWith('.md')))
  const now = new Date().toISOString()

  const created: Proposal[] = []
  for (const item of items) {
    // Ensure a unique filename by appending -2, -3, … on collision.
    const base = slugify(item.title)
    let filename = `${base}.md`
    let n = 2
    while (existing.has(filename)) {
      filename = `${base}-${n}.md`
      n++
    }
    existing.add(filename)

    const proposal: Proposal = {
      id: uuid(),
      title: item.title.trim(),
      status: 'proposed',
      threadId: null,
      createdAt: now,
      body: buildBody({ rationale: item.rationale, scope: item.scope }),
    }
    await writeFile(join(dir, filename), serialize(proposal), 'utf-8')
    created.push(proposal)
  }
  return created
}

export async function setProposalStatus(
  { dir, id, status, threadId }: { dir: string; id: string; status: 'proposed' | 'promoted'; threadId: string | null },
): Promise<Proposal | null> {
  const all = await readAll(dir)
  const entry = all.find((e) => e.proposal.id === id)
  if (!entry) return null
  const updated: Proposal = { ...entry.proposal, status, threadId }
  await writeFile(join(dir, entry.filename), serialize(updated), 'utf-8')
  return updated
}

export async function deleteProposal({ dir, id }: { dir: string; id: string }): Promise<boolean> {
  const all = await readAll(dir)
  const entry = all.find((e) => e.proposal.id === id)
  if (!entry) return false
  await unlink(join(dir, entry.filename))
  return true
}
