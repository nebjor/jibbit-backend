import { z } from "@medusajs/framework/zod"

/** Inhaltlich prüft die Route, damit die Fehlermeldungen deutsch sind. */
export const PostPasswortSchema = z.object({
  aktuelles_passwort: z.string().max(1000),
  neues_passwort: z.string().max(1000),
})
export type PostPasswortBody = z.infer<typeof PostPasswortSchema>
