import { z } from 'zod'
import { DEFAULT_MODEL, DEFAULT_EFFORT, EffortSchema } from '../models.js'

export const ToolSchema = z.object({
  name: z.string().min(1),
  description: z.string(),
  path: z.string().min(1),
})

export type Tool = z.infer<typeof ToolSchema>

export const GlobalConfigSchema = z.object({
  claudeMdTemplate: z.string().default(''),
  frontendMd: z.string().default(''),
  backendMd: z.string().default(''),
  deploymentMd: z.string().default(''),
  testSetupInstructionsMd: z.string().default(''),
  tools: z.array(ToolSchema).default([]),
  // Bootstrap settings (T-059). `projectsRoot` is where new project directories
  // are created (`<projectsRoot>/<slug>`). The Atlas fields name the SHARED
  // cluster every project's per-project DB user is minted in — one-time setup.
  projectsRoot: z.string().default('~/workspace'),
  atlasProjectId: z.string().default(''),
  atlasClusterName: z.string().default(''),
  // Per-spawn-task model defaults (T-090). Each is the model a given `claude` spawn
  // runs under; a thread may override `chatModel` for its own turns. Empty string is
  // invalid — `--model ''` would break the spawn. Old singletons missing these fields
  // backfill to DEFAULT_MODEL via getConfig, preserving prior behavior.
  chatModel: z.string().min(1).default(DEFAULT_MODEL),
  summarizeModel: z.string().min(1).default(DEFAULT_MODEL),
  proposalModel: z.string().min(1).default(DEFAULT_MODEL),
  draftTicketModel: z.string().min(1).default(DEFAULT_MODEL),
  // The ticket-execution agent (T-091) — the coding agent `scripts/run-tickets.sh`
  // spawns to implement a queued ticket. The runner is a distributed bash script
  // that can't import this schema, so the API hands this value to it through the
  // `DIALOCUS_TICKET_MODEL` env var rather than a config read.
  ticketModel: z.string().min(1).default(DEFAULT_MODEL),
  // Default reasoning effort for chat spawns (T-101); a thread may override it.
  // Old singleton docs missing this field backfill via getConfig, like the model fields.
  chatEffort: EffortSchema.default(DEFAULT_EFFORT),
  // Default reasoning effort for the ticket-runner agents (T-102). Like ticketModel,
  // the runner is a distributed bash script that can't read config, so the API hands
  // `Project.ticketEffort ?? this` to it through the `DIALOCUS_TICKET_EFFORT` env var;
  // a per-ticket `Effort:` marker in the ticket file overrides both. Old singleton
  // docs missing this field backfill via getConfig, like chatEffort.
  ticketEffort: EffortSchema.default(DEFAULT_EFFORT),
  updatedAt: z.string().datetime(),
})

export type GlobalConfig = z.infer<typeof GlobalConfigSchema>

export const UpdateGlobalConfigSchema = z.object({
  claudeMdTemplate: z.string().optional(),
  frontendMd: z.string().optional(),
  backendMd: z.string().optional(),
  deploymentMd: z.string().optional(),
  testSetupInstructionsMd: z.string().optional(),
  tools: z.array(ToolSchema).optional(),
  projectsRoot: z.string().optional(),
  atlasProjectId: z.string().optional(),
  atlasClusterName: z.string().optional(),
  chatModel: z.string().min(1).optional(),
  summarizeModel: z.string().min(1).optional(),
  proposalModel: z.string().min(1).optional(),
  draftTicketModel: z.string().min(1).optional(),
  ticketModel: z.string().min(1).optional(),
  chatEffort: EffortSchema.optional(),
  ticketEffort: EffortSchema.optional(),
})

export type UpdateGlobalConfigInput = z.infer<typeof UpdateGlobalConfigSchema>
