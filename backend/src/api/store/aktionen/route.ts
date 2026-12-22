import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

import { mappeAktionen, RohPromotion } from "../../../lib/aktionen"

/**
 * GET /store/aktionen, für den Aktionsbanner im Shop
 * Codes zum Eintippen dürfen nie erscheinen, darum wird doppelt gefiltert (Query und
 * lib/aktionen.ts). Reine Anzeige: Den Rabatt rechnet Medusa im Warenkorb.
 */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)

  const { data } = await query.graph({
    entity: "promotion",
    fields: [
      "code",
      "is_automatic",
      "status",
      "type",
      "campaign.name",
      "campaign.starts_at",
      "campaign.ends_at",
      "application_method.type",
      "application_method.value",
      "application_method.currency_code",
      "application_method.target_type",
      "application_method.allocation",
      "application_method.target_rules.id",
    ],
    filters: { status: "active", is_automatic: true },
  })

  const aktionen = mappeAktionen(data as unknown as RohPromotion[], new Date())

  res.setHeader("Cache-Control", "public, max-age=60")
  res.json({ aktionen })
}
