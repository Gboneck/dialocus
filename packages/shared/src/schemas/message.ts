import { z } from 'zod'

export const AttachmentSchema = z.object({
  type: z.literal('image'),
  path: z.string(),
  mimeType: z.string(),
})

export type Attachment = z.infer<typeof AttachmentSchema>

export const MessageSchema = z.object({
  id: z.string().uuid(),
  threadId: z.string().uuid(),
  role: z.enum(['user', 'assistant']),
  content: z.string(),
  attachments: z.array(AttachmentSchema).default([]),
  createdAt: z.string().datetime(),
})

export type Message = z.infer<typeof MessageSchema>

export const SendMessageSchema = z.object({
  content: z.string().min(1),
  attachments: z.array(AttachmentSchema).optional(),
})

export type SendMessageInput = z.infer<typeof SendMessageSchema>
