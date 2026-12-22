/**
 * Die Abholung ist eine gewöhnliche Shipping Option mit Preis 0. Erkannt wird sie nie am Namen,
 * sondern an einem von drei Markern:
 * 1. `shipping_method.data.pickup === true` (setzt der Provider swiss-shipping, wandert mit der
 *    Bestellung mit)
 * 2. `order.metadata.pickup === true` (setzt die Storefront am Cart)
 * 3. an der Shipping Option selbst `type.code === "pickup"` oder `metadata.pickup === true`, falls
 *    jemand sie im Admin ohne `data` anlegt
 * Adresse und Zeiten stehen auch in der Storefront (`lib/config.ts`): bei einer Änderung beide Orte
 * anpassen.
 */

import type { Logger } from "@medusajs/framework/types"

export const PICKUP_TYPE_CODE = "pickup"

/** Siehe getFulfillmentOptions() in src/modules/swiss-shipping/service.ts. */
export const PICKUP_FULFILLMENT_OPTION_ID = "swiss-pickup"

export interface PickupShippingMethod {
  shipping_option_id?: string | null
  data?: Record<string, unknown> | null
}

export interface PickupOrderLike {
  metadata?: Record<string, unknown> | null
  shipping_methods?: Array<PickupShippingMethod | null> | null
}

export interface PickupShippingOptionLike {
  id?: string | null
  data?: Record<string, unknown> | null
  metadata?: Record<string, unknown> | null
  type?: { code?: string | null } | null
}

function flag(record: Record<string, unknown> | null | undefined): boolean {
  const value = record?.["pickup"]
  return value === true || value === "true"
}

/** Marker 1 und 3, ohne Datenbank. */
export function isPickupShippingOption(option: PickupShippingOptionLike | null | undefined): boolean {
  if (!option) return false
  return (
    option.type?.code === PICKUP_TYPE_CODE ||
    flag(option.metadata) ||
    flag(option.data) ||
    option.data?.["id"] === PICKUP_FULFILLMENT_OPTION_ID
  )
}

/** Marker 1 und 2, ohne Datenbank. */
export function isPickupOrder(order: PickupOrderLike | null | undefined): boolean {
  if (!order) return false
  if (flag(order.metadata)) return true
  return (order.shipping_methods ?? []).some((method) => flag(method?.data))
}

interface QueryLike {
  graph: (input: {
    entity: string
    fields: string[]
    filters: Record<string, unknown>
  }) => Promise<{ data: unknown[] }>
}

/**
 * Lädt für Marker 3 die Shipping Options nach. Scheitert die Abfrage, gilt «Versand»: Eine falsch
 * beschriftete Mail ist besser als keine.
 */
export async function resolvePickup(
  query: QueryLike,
  order: PickupOrderLike,
  logger?: Pick<Logger, "warn">
): Promise<boolean> {
  if (isPickupOrder(order)) return true

  const optionIds = (order.shipping_methods ?? [])
    .map((method) => method?.shipping_option_id)
    .filter((id): id is string => typeof id === "string" && id.length > 0)
  if (!optionIds.length) return false

  try {
    const { data } = await query.graph({
      entity: "shipping_option",
      fields: ["id", "data", "metadata", "type.code"],
      filters: { id: optionIds },
    })
    return (data as PickupShippingOptionLike[]).some(isPickupShippingOption)
  } catch (err) {
    logger?.warn(
      `[pickup] Shipping Options ${optionIds.join(", ")} nicht geladen — Bestellung gilt als Versand: ${
        err instanceof Error ? err.message : String(err)
      }`
    )
    return false
  }
}
