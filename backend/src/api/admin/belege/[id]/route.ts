/**
 *   GET    /admin/belege/:id   Beleg + aktuelle Prüfungen
 *   POST   /admin/belege/:id   Entwurf speichern { daten }
 *   DELETE /admin/belege/:id   Entwurf verwerfen (bestätigte nie)
 */
import { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import type { z } from "@medusajs/framework/zod"

import { BelegDienst } from "../../../../lib/belege/dienst"
import type { BelegDaten } from "../../../../lib/belege/typen"
import { sendeFehler } from "../fehler"
import type { PostBelegDatenSchema } from "../validators"

export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  try {
    res.json(await new BelegDienst().details(req.params.id))
  } catch (e) {
    sendeFehler(res, e)
  }
}

export async function POST(
  req: AuthenticatedMedusaRequest<z.infer<typeof PostBelegDatenSchema>>,
  res: MedusaResponse
) {
  try {
    res.json(await new BelegDienst().speichern(req.params.id, req.validatedBody.daten as BelegDaten))
  } catch (e) {
    sendeFehler(res, e)
  }
}

export async function DELETE(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  try {
    await new BelegDienst().verwerfen(req.params.id)
    res.json({ id: req.params.id, deleted: true })
  } catch (e) {
    sendeFehler(res, e)
  }
}
