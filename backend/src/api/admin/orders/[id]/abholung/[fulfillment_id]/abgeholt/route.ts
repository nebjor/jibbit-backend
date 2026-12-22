import { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { markOrderFulfillmentAsDeliveredWorkflow } from "@medusajs/medusa/core-flows"

import { entscheideAbgeholt } from "../../../../../../../lib/abholung"
import { ladeAbholLage } from "../../../../../../../lib/abholung-daten"

/**
 * POST /admin/orders/:id/abholung/:fulfillment_id/abgeholt, ohne Body
 * Ruft Medusas Workflow direkt auf, weil die Route …/mark-as-delivered gesperrt ist
 * (lib/zugestellt-schutz.ts).
 * `no_notification: true`, damit nie eine Mail «abgeholt» an die Kundin geht, die gerade im Laden
 * stand. Das Log nennt nur IDs.
 */
export async function POST(req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const { id: orderId, fulfillment_id: fulfillmentId } = req.params

  const lage = await ladeAbholLage(req.scope, orderId)
  if (!lage) {
    throw new MedusaError(MedusaError.Types.NOT_FOUND, `Bestellung ${orderId} nicht gefunden.`)
  }
  const entscheid = entscheideAbgeholt(lage, fulfillmentId)
  if (!entscheid.ok) {
    throw new MedusaError(
      entscheid.art === "not_found" ? MedusaError.Types.NOT_FOUND : MedusaError.Types.NOT_ALLOWED,
      entscheid.fehler
    )
  }

  await markOrderFulfillmentAsDeliveredWorkflow(req.scope).run({
    input: { orderId, fulfillmentId, no_notification: true },
  })

  req.scope
    .resolve(ContainerRegistrationKeys.LOGGER)
    .info(
      `[abholung] Bestellung ${orderId}, Fulfillment ${fulfillmentId}: abgeholt, markiert durch ` +
        `${req.auth_context?.actor_type ?? "unbekannt"} ${req.auth_context?.actor_id ?? "unbekannt"}.`
    )

  res.json({ order_id: orderId, fulfillment_id: fulfillmentId, abgeholt: true })
}
