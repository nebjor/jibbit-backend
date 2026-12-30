/** POST /admin/belege/:id/bestaetigen { daten, akzeptierte_warnungen } */
import { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import type { z } from "@medusajs/framework/zod"

import { BelegDienst } from "../../../../../lib/belege/dienst"
import type { BelegDaten } from "../../../../../lib/belege/typen"
import { sendeFehler } from "../../fehler"
import type { PostBestaetigenSchema } from "../../validators"

export async function POST(
  req: AuthenticatedMedusaRequest<z.infer<typeof PostBestaetigenSchema>>,
  res: MedusaResponse
) {
  const { daten, akzeptierte_warnungen } = req.validatedBody
  try {
    res.json(
      await new BelegDienst().bestaetigen(
        req.params.id,
        daten as BelegDaten,
        akzeptierte_warnungen,
        req.auth_context?.actor_id ?? null
      )
    )
  } catch (e) {
    sendeFehler(res, e)
  }
}
