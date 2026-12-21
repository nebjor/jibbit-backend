import { MedusaNextFunction, MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

/**
 * «Als geliefert markieren» wird bewusst nicht benutzt: Die Inhaberin weiss,
 * wann sie versendet hat («Als versendet markieren»), nicht aber, wann die
 * Post zustellt. Abholbestellungen werden mit «Wurde abgeholt» abgeschlossen
 * (./abholung.ts): Das setzt zwar ebenfalls «geliefert», läuft aber über eine
 * eigene Route, die Medusas Workflow direkt aufruft — diese Sperre betrifft
 * sie nicht. Das Dashboard bietet die Aktion trotzdem an; Admin-
 * Erweiterungen können eingebaute Schaltflächen in Medusa 2.13 nicht
 * ausblenden. Das Widget `zugestellt-ausblenden` versteckt den Knopf, diese
 * Middleware ist der Riegel dahinter: Die Route
 * POST /admin/orders/:id/fulfillments/:fulfillment_id/mark-as-delivered
 * wird abgelehnt, auch bei direktem API-Aufruf oder zwischengespeicherter
 * Oberfläche. Nichts im Shop liest `delivered_at`.
 */
export const ZUGESTELLT_NICHT_VERWENDET =
  "«Als geliefert markieren» wird in diesem Shop nicht verwendet. " +
  "Versand: «Als versendet markieren», Abholung im Laden: «Wurde abgeholt»."

export function sperreAlsGeliefertMarkieren(
  _req: MedusaRequest,
  res: MedusaResponse,
  _next: MedusaNextFunction
) {
  res.status(403).json({
    type: "not_allowed",
    message: ZUGESTELLT_NICHT_VERWENDET,
  })
}
