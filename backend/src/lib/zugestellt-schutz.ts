import { MedusaNextFunction, MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

/**
 * «Als geliefert markieren» wird bewusst nicht benutzt: Der Shop weiss, wann er versendet hat,
 * nicht, wann die Post zustellt. Admin-Erweiterungen können eingebaute Schaltflächen nicht
 * entfernen, darum versteckt ein Widget den Knopf und diese Middleware sperrt die Route.
 * «Wurde abgeholt» läuft über eine eigene Route und ist nicht betroffen.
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
