import { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { MedusaError } from "@medusajs/framework/utils"

import { offeneAbholungen } from "../../../../../lib/abholung"
import { ladeAbholLage } from "../../../../../lib/abholung-daten"

/**
 * GET /admin/orders/:id/abholung — ist das eine Abholbestellung, und welche
 * Fulfillments sind noch nicht abgeholt?
 *
 * Für das Widget «Abholung» (src/admin/widgets/abholung-widget.tsx). Die
 * Detailseite des Dashboards lädt die Shipping Option der Versandmethode
 * nicht mit, darum entscheidet hier der Server mit `resolvePickup` (alle drei
 * Marker, ../../../../../lib/pickup.ts).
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
