import { MedusaResponse } from "@medusajs/framework/http"

import { BelegFehler } from "../../../lib/belege/dienst"

/** Erwartete Fehler mit lesbarer Meldung; alles andere an Medusa. */
export function sendeFehler(res: MedusaResponse, e: unknown) {
  if (e instanceof BelegFehler) {
    res.status(e.status).json({ message: e.message, beleg_id: e.beleg_id ?? null })
    return
  }
  throw e
}
