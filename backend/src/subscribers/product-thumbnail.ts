import type {
  SubscriberArgs,
  SubscriberConfig,
} from "@medusajs/framework/subscribers"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

import { backfillProductThumbnails } from "../lib/product-thumbnail"

/**
 * Regeln: lib/product-thumbnail.ts. Keine Schleife: Das eigene Update löst wieder product.updated
 * aus, findet dann aber ein gesetztes Thumbnail vor.
 */

type ProductEventData = { id: string } | { id: string }[]

export default async function productThumbnailHandler({
  event: { data },
  container,
}: SubscriberArgs<ProductEventData>) {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)

  // Je nach Workflow ein einzelnes { id } oder ein Array (Batch-Update).
  const ids = (Array.isArray(data) ? data : [data])
    .map((entry) => entry?.id)
    .filter((id): id is string => typeof id === "string" && id !== "")

  if (!ids.length) {
    return
  }

  try {
    const filled = await backfillProductThumbnails(container, ids)
    if (filled > 0) {
      logger.info(
        `[thumbnail] ${filled} Produkt(e) automatisch mit Vorschaubild versehen.`
      )
    }
  } catch (err) {
    // Nicht werfen: Die stündliche Nachpflege (jobs/product-thumbnail-backfill.ts) holt es nach.
    logger.error(
      `[thumbnail] Vorschaubild konnte nicht gesetzt werden: ${
        err instanceof Error ? err.message : "unbekannter Fehler"
      }`
    )
  }
}

export const config: SubscriberConfig = {
  event: ["product.created", "product.updated"],
}
