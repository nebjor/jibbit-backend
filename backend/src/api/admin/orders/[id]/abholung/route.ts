import { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"

import { offeneAbholungen } from "../../../../../lib/abholung"
import { ladeAbholLage } from "../../../../../lib/abholung-daten"

/**
 * GET /admin/orders/:id/abholung, für das Widget «Abholung»
 * Das Dashboard lädt die Shipping Option nicht mit, darum entscheidet der Server mit
 * `resolvePickup`.
 */
export async function GET(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const lage = await ladeAbholLage(req.scope, req.params.id)
  if (!lage) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, `Bestellung ${req.params.id} nicht gefunden.`)
  }
  res.json({
    order_id: lage.order_id,
    abholung: lage.abholung,
    offen: offeneAbholungen(lage.lieferungen).map((l) => l.id),
  })
}
