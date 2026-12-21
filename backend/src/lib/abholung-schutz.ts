import type { MedusaNextFunction, MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

import { MELDUNG_VERSENDET_GESPERRT } from "./abholung"
import { ladeAbholLage } from "./abholung-daten"

/**
 * Sperre «Als versendet markieren» für Abholbestellungen.
 *
 * Die Abholung ist eine gewöhnliche Shipping Option ohne Fulfillment-Set vom
 * Typ `pickup` (docs/abholung-im-laden.md), darum bietet das Dashboard auch
 * bei Abholbestellungen «Als versendet markieren» an. Dort ist der richtige
 * Schritt aber «Wurde abgeholt» (./abholung.ts). Das Widget `abholung` blendet
 * den Knopf aus; diese Middleware ist der Riegel dahinter für
 * POST /admin/orders/:id/fulfillments/:fulfillment_id/shipments — auch bei
 * direktem API-Aufruf oder zwischengespeicherter Oberfläche.
 *
 * Versandbestellungen laufen unverändert durch.
 *
 * Lässt sich nicht feststellen, ob es eine Abholung ist (Datenbankfehler),
 * geht der Request DURCH und es steht eine Warnung im Log. Begründung: Ein
 * fälschlich gesperrter Versand hält das Kerngeschäft auf (Paket ist weg, im
 * Admin nicht als versendet erfassbar, keine Versandbestätigung). Ein
 * fälschlich durchgelassener Abholauftrag ist dagegen harmlos: Er steht als
 * «versendet» da, und eine zweite Abholbereit-Mail gibt es nicht (gleicher
 * Schlüssel `shipping-confirmation:<Fulfillment-ID>`, ./shipment-mail.ts).
 * `resolvePickup` selbst entscheidet im Zweifel genauso («Versand»).
 * Unbekannte Bestellung: ebenfalls durch, Medusas Route antwortet dann 404.
 */
export async function sperreVersendetBeiAbholung(
  req: MedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction
) {
  const orderId = req.params?.id
  let abholung = false
  try {
    abholung = Boolean(orderId) && (await ladeAbholLage(req.scope, orderId))?.abholung === true
  } catch (err) {
    try {
      req.scope
        .resolve(ContainerRegistrationKeys.LOGGER)
        .warn(
          `[abholung] Bestellung ${orderId}: Abholung nicht feststellbar — «Als versendet markieren» ` +
            `wird durchgelassen: ${err instanceof Error ? err.message : String(err)}`
        )
    } catch {
      // Ohne Logger trotzdem weiter: Der Versand darf daran nicht hängen.
    }
    return next()
  }

  if (abholung) {
    res.status(403).json({ type: "not_allowed", message: MELDUNG_VERSENDET_GESPERRT })
    return
  }
  return next()
}
