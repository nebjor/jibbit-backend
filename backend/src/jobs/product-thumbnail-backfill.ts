import { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

import { backfillProductThumbnails } from "../lib/product-thumbnail"

/**
 * Auffangnetz für subscribers/product-thumbnail.ts, falls dort ein Ereignis verloren geht. Regeln:
 * lib/product-thumbnail.ts
 */

export default async function productThumbnailBackfillJob(
  container: MedusaContainer
) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)

  try {
    const filled = await backfillProductThumbnails(container)
    if (filled > 0) {
      logger.info(
        `[thumbnail] Nachpflege: ${filled} Produkt(e) mit Vorschaubild versehen.`
      )
    }
  } catch (err) {
    // Nicht werfen, der nächste Lauf kommt in einer Stunde.
    logger.error(
      `[thumbnail] Nachpflege fehlgeschlagen: ${
        err instanceof Error ? err.message : "unbekannter Fehler"
      }`
    )
  }
}

export const config = {
  name: "product-thumbnail-backfill",
  schedule: "0 * * * *",
}
