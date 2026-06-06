import { z } from 'zod'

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
})

export type UpdateGlobalConfigInput = z.infer<typeof UpdateGlobalConfigSchema>
