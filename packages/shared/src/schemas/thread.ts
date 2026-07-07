import { z } from 'zod'
import { EffortSchema } from '../models.js'

export const ModeSchema = z.enum(['tech-lead', 'product-design'])
export type Mode = z.infer<typeof ModeSchema>

export const AttachmentSchema = z.object({
  path: z.string(),
  filename: z.string(),
})

export type Attachment = z.infer<typeof AttachmentSchema>

export const MessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  attachments: z.array(AttachmentSchema).optional(),
  timestamp: z.string().datetime(),
})

export type Message = z.infer<typeof MessageSchema>

export const ThreadSchema = z.object({
  id: z.string().uuid(),
  projectId: z.string().uuid(),
  mode: ModeSchema,
  title: z.string().min(1),
  claudeSessionId: z.string().nullable().default(null),
  // Per-thread chat model override (T-090). Null → use GlobalConfig.chatModel.
  // Editable after creation (unlike `mode`); changing it does not reset the session.
  model: z.string().min(1).nullable().default(null),
  // Per-thread chat effort override (T-101). Null → use GlobalConfig.chatEffort.
  // Mirrors `model`: editable after creation, changing it does not reset the session.
  effort: EffortSchema.nullable().default(null),
  // Explicit link back to the Next Steps proposal this thread discusses (set on
  // promote, cleared when the proposal is removed). Null for ordinary threads.
  proposalId: z.string().uuid().nullable().optional(),
  messages: z.array(MessageSchema).default([]),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
})

export type Thread = z.infer<typeof ThreadSchema>

export const CreateThreadSchema = z.object({
  mode: ModeSchema,
  title: z.string().min(1),
  model: z.string().min(1).optional(),
})

export type CreateThreadInput = z.infer<typeof CreateThreadSchema>

// Body for editing a thread's chat model override (PUT /api/threads/:id/model).
export const UpdateThreadModelSchema = z.object({
  model: z.string().min(1),
})

export type UpdateThreadModelInput = z.infer<typeof UpdateThreadModelSchema>

// Body for editing a thread's chat effort override (PUT /api/threads/:id/effort).
export const UpdateThreadEffortSchema = z.object({
  effort: EffortSchema,
})

export type UpdateThreadEffortInput = z.infer<typeof UpdateThreadEffortSchema>

export const SendMessageSchema = z.object({
  content: z.string().min(1),
  attachments: z.array(AttachmentSchema).optional(),
})

export type SendMessageInput = z.infer<typeof SendMessageSchema>

export const StopMessageSchema = z.object({
  turnKey: z.string(),
})
