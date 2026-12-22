import type { MedusaNextFunction, MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

import { MELDUNG_VERSENDET_GESPERRT } from "./abholung"
import { ladeAbholLage } from "./abholung-daten"

/**
 * Riegel hinter dem Widget `abholung`: sperrt «Als versendet markieren» für Abholbestellungen auch
 * beim direkten API-Aufruf.
 * Lässt sich nicht feststellen, ob es eine Abholung ist, geht der Request durch: Ein fälschlich
 * gesperrter Versand hält das Kerngeschäft auf, ein durchgelassener Abholauftrag ist harmlos (keine
 * zweite Mail, gleicher Schlüssel). Bei unbekannter Bestellung antwortet Medusas Route mit 404.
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
