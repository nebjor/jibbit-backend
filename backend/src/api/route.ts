import type { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"

/**
 * Die Wurzel der API-Domain leitet ins Admin-Dashboard.
 * 302 statt 301, weil Browser ein 301 dauerhaft speichern. `/app` entscheidet selbst zwischen
 * Dashboard und Anmeldung.
 */
export const GET = async (_req: MedusaRequest, res: MedusaResponse) => {
  res.redirect(302, "/app")
}
