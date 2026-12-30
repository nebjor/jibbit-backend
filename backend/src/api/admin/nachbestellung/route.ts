/**
 * GET /admin/nachbestellung — Einstellungen für das Widget: Modus, Grenzen,
 * welche Lieferanten Zugangsdaten haben. Nie die Zugangsdaten selbst.
 */
import { AuthenticatedMedusaRequest, MedusaResponse } from "@medusajs/framework/http"

import { LIEFERANT_IDS, NACHBESTELL_LIEFERANTEN } from "../../../lib/nachbestellung/erkennung"
import { eingerichtet, leseKonfig } from "../../../lib/nachbestellung/konfig"

export async function GET(_req: AuthenticatedMedusaRequest, res: MedusaResponse) {
  const konfig = leseKonfig()
  const da = eingerichtet()
  res.json({
    modus: konfig.modus,
    max_betrag: konfig.maxBetrag,
    max_menge: konfig.maxMenge,
    lieferanten: LIEFERANT_IDS.map((id) => ({
      id,
      name: NACHBESTELL_LIEFERANTEN[id].name,
      waehrung: NACHBESTELL_LIEFERANTEN[id].waehrung,
      eingerichtet: da[id],
    })),
  })
}
