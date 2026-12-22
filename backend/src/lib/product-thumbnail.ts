/**
 * Medusa führt `images` (Galerie unter «Media») und `thumbnail` getrennt; die Produktliste im Admin
 * zeigt nur `thumbnail`. Fehlt es, setzen wir das erste Bild ein.
 * Ein gesetztes Thumbnail wird nie überschrieben, es kann absichtlich gewählt sein.
 */

import { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import { updateProductsWorkflow } from "@medusajs/medusa/core-flows"

export type ProductThumbnailRow = {
  id: string
  thumbnail?: string | null
  images?: { url?: string | null; rank?: number | null }[] | null
}

export function hasThumbnail(thumbnail: string | null | undefined): boolean {
  return typeof thumbnail === "string" && thumbnail.trim() !== ""
}

/**
 * Massgeblich ist `rank`; die Reihenfolge der Datenbankzeilen ist nach einem Update nicht
 * garantiert.
 */
export function firstImageUrl(row: ProductThumbnailRow): string | null {
  const images = (row.images ?? []).filter(
    (img): img is { url: string; rank?: number | null } =>
      typeof img?.url === "string" && img.url.trim() !== ""
  )
  if (!images.length) {
    return null
  }

  const sorted = [...images].sort(
    (a, b) =>
      (typeof a.rank === "number" ? a.rank : Number.MAX_SAFE_INTEGER) -
      (typeof b.rank === "number" ? b.rank : Number.MAX_SAFE_INTEGER)
  )
  return sorted[0].url
}

export function planThumbnailBackfill(
  products: ProductThumbnailRow[]
): { id: string; thumbnail: string }[] {
  const updates: { id: string; thumbnail: string }[] = []

  for (const product of products) {
    if (hasThumbnail(product.thumbnail)) {
      continue
    }
    const url = firstImageUrl(product)
    if (url) {
      updates.push({ id: product.id, thumbnail: url })
    }
  }

  return updates
}

/**
 * Ohne `ids` für den ganzen Katalog. Schreibt nur `thumbnail`: Mit `images` würde das Update
 * Bildzeilen löschen und neu anlegen. Das ausgelöste product.updated findet danach ein gesetztes
 * Thumbnail vor, es gibt also keine Schleife.
 */
export async function backfillProductThumbnails(
  container: MedusaContainer,
  ids?: string[]
): Promise<number> {
  if (ids && !ids.length) {
    return 0
  }

  const query = container.resolve(ContainerRegistrationKeys.QUERY)

  const { data: products } = await query.graph({
    entity: "product",
    fields: ["id", "thumbnail", "images.url", "images.rank"],
    ...(ids ? { filters: { id: ids } } : {}),
  })

  const updates = planThumbnailBackfill(products as ProductThumbnailRow[])
  if (!updates.length) {
    return 0
  }

  await updateProductsWorkflow(container).run({
    input: { products: updates },
  })

  return updates.length
}
