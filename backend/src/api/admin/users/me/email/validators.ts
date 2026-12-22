import { z } from "@medusajs/framework/zod"

/** Geprüft wird die Adresse in der Route, damit die Meldung deutsch ist. */
export const PostAdminEmailSchema = z.object({
  email: z.string().max(320),
  password: z.string().max(1000),
})
export type PostAdminEmailBody = z.infer<typeof PostAdminEmailSchema>
