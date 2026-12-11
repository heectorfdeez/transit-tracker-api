import { z } from "zod"

export const MobilityApiConfigSchema = z.strictObject({
  url: z.string().url(),
  timeout: z.number().int().positive().default(10000),
})

export type MobilityApiConfig = z.infer<typeof MobilityApiConfigSchema>
