import { z } from 'zod'

export const ProjectSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(1),
  directory: z.string().min(1),
  fePort: z.number().optional(),
  bePort: z.number().optional(),
  // Deploy config (non-secret) — the manifest params plus how to dispatch the
  // GitHub Actions workflow. Secrets live in the out-of-repo store, never here.
  gcpProject: z.string().optional(),
  region: z.string().optional(),
  apiServiceName: z.string().optional(),
  firebaseProject: z.string().optional(),
  hostingSite: z.string().optional(),
  deployWorkflow: z.string().optional(), // workflow file, default deploy.yml
  deployRef: z.string().optional(), // git ref to deploy, default main
  productionUrl: z.string().optional(),
  // Next Steps proposal engine — opt-in per project. Default treated as false when absent.
  nextStepsEnabled: z.boolean().optional(),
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
  gcpProject: z.string().optional().nullable(),
  region: z.string().optional().nullable(),
  apiServiceName: z.string().optional().nullable(),
  firebaseProject: z.string().optional().nullable(),
  hostingSite: z.string().optional().nullable(),
  deployWorkflow: z.string().optional().nullable(),
  deployRef: z.string().optional().nullable(),
  productionUrl: z.string().optional().nullable(),
  nextStepsEnabled: z.boolean().optional().nullable(),
})

export type UpdateProjectInput = z.infer<typeof UpdateProjectSchema>
