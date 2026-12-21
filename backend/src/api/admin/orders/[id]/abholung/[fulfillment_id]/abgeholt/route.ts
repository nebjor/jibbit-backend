import { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys, MedusaError } from "@medusajs/framework/utils"
import { markOrderFulfillmentAsDeliveredWorkflow } from "@medusajs/medusa/core-flows"

import { entscheideAbgeholt } from "../../../../../../../lib/abholung"
import { ladeAbholLage } from "../../../../../../../lib/abholung-daten"

/**
 * POST /admin/orders/:id/abholung/:fulfillment_id/abgeholt — «Wurde abgeholt».
 *
 * Nur für Abholbestellungen (`resolvePickup`); Regeln in
 * ../../../../../../../lib/abholung.ts. Danach läuft Medusas eigener
 * `markOrderFulfillmentAsDeliveredWorkflow`: Er setzt `delivered_at` am
 * Fulfillment und bucht die Menge als geliefert auf die Bestellung. Ein
 * vorheriges «Als versendet markieren» braucht er nicht.
 *
 * Medusas eigene Route …/mark-as-delivered bleibt gesperrt
 * (lib/zugestellt-schutz.ts); diese Route ruft den Workflow direkt auf und
 * ist davon nicht betroffen.
 *
 * `no_notification: true`: Medusa löst danach `delivery.created` aus. Kein
 * Subscriber hier hört darauf, und eine Mail «abgeholt» an die Kundin, die
 * gerade im Laden stand, ist nicht vorgesehen — das Flag hält es so, falls
 * später einer dazukommt.
 *
 * Kein Body. Das Log nennt nur IDs.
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
