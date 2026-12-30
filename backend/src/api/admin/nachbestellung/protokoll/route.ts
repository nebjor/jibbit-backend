/**
 * GET /admin/nachbestellung/protokoll?artikelnummer=…&limit=… — letzte Versuche,
 * neueste zuerst.
 */
import { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { leseProtokoll } from "../../../../lib/nachbestellung/protokoll"

export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const artikelnummer =
    typeof req.query.artikelnummer === "string" ? req.query.artikelnummer : undefined
  const limit = Math.min(Math.max(Number(req.query.limit) || 20, 1), 200)
  res.json({ eintraege: await leseProtokoll({ artikelnummer, limit }) })
}
