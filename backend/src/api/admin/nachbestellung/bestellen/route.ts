/**
 * POST /admin/nachbestellung/bestellen — mit dem Beleg aus der Vorschau
 * verbindlich bestellen (im Modus «probelauf»: bis vor das Absenden).
 */
import { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { bestellen } from "../../../../lib/nachbestellung/dienst"
import { sendeFehler } from "../fehler"
import { PostBestellenBody } from "../validators"

export async function POST(
  req: AuthenticatedMedusaRequest<PostBestellenBody>,
  res: MedusaResponse
) {
  try {
    res.json(
      await bestellen({ beleg: req.validatedBody.beleg, benutzer: req.auth_context?.actor_id })
    )
  } catch (e) {
    sendeFehler(res, e)
  }
}
