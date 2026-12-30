import { z } from "@medusajs/framework/zod"

export const PostVorschauSchema = z.object({
  lieferant: z.enum(["hemagnova", "knistermann"]),
  positionen: z
    .array(
      z.object({
        artikelnummer: z.string().trim().min(1).max(64),
        menge: z.number().int().min(1),
      })
    )
    .min(1)
    .max(30),
  product_id: z.string().max(64).optional(),
})
export type PostVorschauBody = z.infer<typeof PostVorschauSchema>

export const PostBestellenSchema = z.object({
  beleg: z.string().min(10).max(8000),
  /** Die zweite Bestätigung muss ausdrücklich mitkommen. */
  bestaetigt: z.literal(true),
})
export type PostBestellenBody = z.infer<typeof PostBestellenSchema>
