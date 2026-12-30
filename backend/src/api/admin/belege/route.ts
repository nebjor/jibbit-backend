/**
 * Beleg-Inbox (docs/belege.md).
 *   GET  /admin/belege   Liste (neueste zuerst)
 *   POST /admin/belege   Datei hochladen → erkannter Entwurf + Prüfungen
 */
import { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import type { z } from "@medusajs/framework/zod"

import { BelegDienst } from "../../../lib/belege/dienst"
import { belegMeta } from "../../../lib/belege/typen"
import { sendeFehler } from "./fehler"
import type { PostBelegSchema } from "./validators"

export async function GET(_req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const belege = await new BelegDienst().liste()
  res.json({ belege: belege.map(belegMeta) })
}

export async function POST(
  req: AuthenticatedMedusaRequest<z.infer<typeof PostBelegSchema>>,
  res: MedusaResponse
) {
  const { dateiname, inhalt_base64 } = req.validatedBody
  try {
    const antwort = await new BelegDienst().hochladen(
      { name: dateiname, inhalt: Buffer.from(inhalt_base64, "base64") },
      req.auth_context?.actor_id ?? null
    )
    res.status(201).json(antwort)
  } catch (e) {
    sendeFehler(res, e)
  }
}
