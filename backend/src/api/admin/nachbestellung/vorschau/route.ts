/**
 * POST /admin/nachbestellung/vorschau — Warenkorb beim Lieferanten füllen,
 * echten Betrag lesen, Warenkorb wieder leeren. Bestellt NICHTS. Liefert den
 * signierten Beleg, mit dem /bestellen danach genau das bestellt.
 */
import { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { vorschau } from "../../../../lib/nachbestellung/dienst"
import { sendeFehler } from "../fehler"
import { PostVorschauBody } from "../validators"

export async function POST(
  req: AuthenticatedMedusaRequest<PostVorschauBody>,
  res: MedusaResponse
) {
  try {
    res.json(await vorschau(req.validatedBody))
  } catch (e) {
    sendeFehler(res, e)
  }
}
