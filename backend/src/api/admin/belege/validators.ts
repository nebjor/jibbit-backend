import { z } from "@medusajs/framework/zod"

import { BELEG_ARTEN, WAEHRUNGEN } from "../../../lib/belege/typen"

const datum = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Datum im Format JJJJ-MM-TT.")
  .nullable()
const betrag = z.number().finite().gte(-10_000_000).lte(10_000_000)
const text = (max: number) => z.string().trim().max(max)
const optText = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((s) => (s ? s : null))

export const BelegDatenSchema = z.object({
  art: z.enum(BELEG_ARTEN),
  lieferant: text(200),
  beleg_nummer: optText(80),
  datum,
  faellig: datum,
  waehrung: z.enum(WAEHRUNGEN),
  kurs_chf: z.number().finite().positive().lte(100).nullable(),
  total: betrag.nullable(),
  netto: betrag.nullable(),
  mwst: z
    .array(z.object({ satz: z.number().finite().gte(0).lte(100), basis: betrag.nullable(), betrag }))
    .max(10),
  mwst_nummer: optText(40),
  iban: optText(40),
  referenz: optText(40),
  positionen: z
    .array(
      z.object({
        artikelnummer: optText(64),
        bezeichnung: text(300),
        menge: z.number().finite().gte(-1_000_000).lte(1_000_000).nullable(),
        einzelpreis: betrag.nullable(),
        betrag: betrag.nullable(),
      })
    )
    .max(500),
  notiz: optText(2000),
})

/** POST /admin/belege — Datei als Base64 im JSON (max. 15 MB Datei). */
export const PostBelegSchema = z.object({
  dateiname: z.string().trim().min(1).max(200),
  inhalt_base64: z
    .string()
    .min(4)
    .max(21_000_000, "Die Datei ist zu gross (max. 15 MB).")
    .regex(/^[A-Za-z0-9+/=\s]+$/, "Ungültiger Dateiinhalt."),
})

/** POST /admin/belege/:id — Entwurf speichern. */
export const PostBelegDatenSchema = z.object({ daten: BelegDatenSchema })

/** POST /admin/belege/:id/bestaetigen */
export const PostBestaetigenSchema = z.object({
  daten: BelegDatenSchema,
  akzeptierte_warnungen: z.array(z.string().max(1000)).max(50).default([]),
})
