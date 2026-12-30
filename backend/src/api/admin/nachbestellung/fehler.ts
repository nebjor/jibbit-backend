import { MedusaResponse } from "@medusajs/framework/http"

import { NachbestellFehler } from "../../../lib/nachbestellung/typen"

/**
 * Fehler der Nachbestellung als 422 mit lesbarer Meldung an das Widget.
 * `unklar` sagt dem Widget, dass es NICHT «nochmals versuchen» anbieten darf.
 * Alles andere ist ein Programmfehler und geht an Medusas Fehlerbehandlung.
 */
export function sendeFehler(res: MedusaResponse, e: unknown) {
  if (e instanceof NachbestellFehler) {
    res.status(422).json({ message: e.message, unklar: e.unklar })
    return
  }
  throw e
}
