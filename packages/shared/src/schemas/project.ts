import { z } from 'zod'

export const ProjectSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1),
  workingDirectory: z.string().optional(),
  fePort: z.number().int().min(1).max(65535).optional(),
  bePort: z.number().int().min(1).max(65535).optional(),
  defaultContextIds: z.array(z.string().uuid()).default([]),
  productContext: z.string().default(''),
  engineeringContext: z.string().default(''),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
})

export type Project = z.infer<typeof ProjectSchema>

export const CreateProjectSchema = z.object({
  name: z.string().min(1),
  workingDirectory: z.string().optional(),
  fePort: z.number().int().min(1).max(65535).optional(),
  bePort: z.number().int().min(1).max(65535).optional(),
  defaultContextIds: z.array(z.string().uuid()).optional(),
})

export type CreateProjectInput = z.infer<typeof CreateProjectSchema>

export const UpdateProjectSchema = z.object({
  name: z.string().min(1).optional(),
  workingDirectory: z.string().nullable().optional(),
  fePort: z.number().int().min(1).max(65535).nullable().optional(),
  bePort: z.number().int().min(1).max(65535).nullable().optional(),
  defaultContextIds: z.array(z.string().uuid()).optional(),
  productContext: z.string().optional(),
  engineeringContext: z.string().optional(),
})

export type UpdateProjectInput = z.infer<typeof UpdateProjectSchema>
