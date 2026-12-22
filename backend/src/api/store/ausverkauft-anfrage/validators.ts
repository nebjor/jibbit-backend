import { z } from "@medusajs/framework/zod"

/** Nur die ID: Titel und Bestand lädt die Route selbst, dem Browser glaubt sie nichts weiter. */
export const PostAusverkauftAnfrageSchema = z.object({
  product_id: z.string().trim().regex(/^prod_[A-Za-z0-9]{1,64}$/, "Unbekannter Artikel."),
})
export type PostAusverkauftAnfrageBody = z.infer<typeof PostAusverkauftAnfrageSchema>
