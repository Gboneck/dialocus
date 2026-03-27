import { z } from 'zod'

export const ContextDocumentSchema = z.object({
  id: z.string().uuid(),
  title: z.string().min(1),
  content: z.string(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
})

export type ContextDocument = z.infer<typeof ContextDocumentSchema>

export const CreateContextSchema = z.object({
  title: z.string().min(1),
  content: z.string(),
})

export type CreateContextInput = z.infer<typeof CreateContextSchema>

export const UpdateContextSchema = z.object({
  title: z.string().min(1).optional(),
  content: z.string().optional(),
})

export type UpdateContextInput = z.infer<typeof UpdateContextSchema>
