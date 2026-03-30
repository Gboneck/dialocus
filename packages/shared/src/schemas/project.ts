import { z } from 'zod'

export const ProjectSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1),
  directory: z.string().min(1),
  fePort: z.number().optional(),
  bePort: z.number().optional(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
})

export type Project = z.infer<typeof ProjectSchema>

export const CreateProjectSchema = z.object({
  name: z.string().min(1),
  directory: z.string().min(1),
})

export type CreateProjectInput = z.infer<typeof CreateProjectSchema>

export const UpdateProjectSchema = z.object({
  name: z.string().min(1).optional(),
  directory: z.string().min(1).optional(),
  fePort: z.number().optional().nullable(),
  bePort: z.number().optional().nullable(),
})

export type UpdateProjectInput = z.infer<typeof UpdateProjectSchema>
