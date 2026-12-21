import { z } from "@medusajs/framework/zod"

/**
 * Anfrage für einen ausverkauften Artikel («Nachbestellung anfragen»).
 *
 * Obergrenzen — die Storefront prüft dieselben Werte, aber nur die Route zählt.
 * Namen und Preise schickt der Shop bewusst NICHT mit: die Route lädt den
 * Artikel selbst und glaubt dem Browser nur die IDs.
 */
export const MENGE_MIN = 1
/**
 * 100 Einheiten der gewählten Variante: deckt mehrere 30er-Kartons ab, also
 * jede realistische Ladenmenge. Grössere Mengen sind ein Fall für eine
 * persönliche Anfrage — und eine Zahl wie 999999 im Betreff nützt niemandem.
 */
export const MENGE_MAX = 100
export const EMAIL_MAX = 254

/** Medusa-IDs: Präfix, Unterstrich, ULID. Grosszügig, aber ohne Sonderzeichen. */
const PRODUKT_ID_RE = /^prod_[A-Za-z0-9]{1,64}$/
const VARIANTE_ID_RE = /^variant_[A-Za-z0-9]{1,64}$/
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export const PostAusverkauftAnfrageSchema = z.object({
  product_id: z.string().trim().regex(PRODUKT_ID_RE, "Unbekannter Artikel."),
  variant_id: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v ? v : undefined))
    .refine((v) => v === undefined || VARIANTE_ID_RE.test(v), "Unbekannte Variante."),
  menge: z
    .number()
    .int("Die Menge muss eine ganze Zahl sein.")
    .min(MENGE_MIN, `Die Menge muss mindestens ${MENGE_MIN} sein.`)
    .max(MENGE_MAX, `Die Menge darf höchstens ${MENGE_MAX} sein.`),
  /**
   * Nur für Gäste. Bei angemeldeten Kundinnen ignoriert die Route das Feld und
   * nimmt die Adresse aus dem Konto. Ob sie fehlt, prüft die Route (sie weiss,
   * ob jemand angemeldet ist), hier nur das Format.
   */
  email: z
    .string()
    .trim()
    .max(EMAIL_MAX)
    .optional()
    .transform((v) => (v ? v : undefined))
    .refine((v) => v === undefined || EMAIL_RE.test(v), "Die E-Mail-Adresse ist ungültig."),
})
export type PostAusverkauftAnfrageBody = z.infer<typeof PostAusverkauftAnfrageSchema>
