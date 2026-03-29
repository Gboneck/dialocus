import { z } from 'zod'

export const ThreadSchema = z.object({
  id: z.string().uuid(),
  projectId: z.string().uuid(),
  title: z.string().min(1),
  engineerMode: z.boolean().default(false),
  contextIds: z.array(z.string().uuid()).default([]),
  compressedMemory: z.string().nullable().default(null),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
})

export type Thread = z.infer<typeof ThreadSchema>

export const CreateThreadSchema = z.object({
  title: z.string().min(1),
  contextIds: z.array(z.string().uuid()).optional(),
})

export type CreateThreadInput = z.infer<typeof CreateThreadSchema>

export const UpdateThreadSchema = z.object({
  title: z.string().min(1).optional(),
  engineerMode: z.boolean().optional(),
  contextIds: z.array(z.string().uuid()).optional(),
})

export type UpdateThreadInput = z.infer<typeof UpdateThreadSchema>
