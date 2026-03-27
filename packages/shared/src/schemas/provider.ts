import { z } from 'zod'

export const ProviderNameSchema = z.enum(['anthropic', 'openai'])
export type ProviderName = z.infer<typeof ProviderNameSchema>

export const ProviderSettingsSchema = z.object({
  activeProvider: ProviderNameSchema,
})

export type ProviderSettings = z.infer<typeof ProviderSettingsSchema>
