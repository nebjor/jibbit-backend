import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

import type { AbholLage, AbholLieferung } from "./abholung"
import { type PickupOrderLike, resolvePickup } from "./pickup"

/**
 * Lädt, was «Wurde abgeholt» und die Sperre «Als versendet markieren» über
 * eine Bestellung wissen müssen. Abholung ja/nein entscheidet `resolvePickup`
 * (./pickup.ts) — dieselben drei Marker wie für die Mails.
 */

const ORDER_FIELDS = [
  "id",
  "status",
  "canceled_at",
  "metadata",
  "shipping_methods.shipping_option_id",
  "shipping_methods.data",
  "fulfillments.id",
  "fulfillments.created_at",
  "fulfillments.canceled_at",
  "fulfillments.shipped_at",
  "fulfillments.delivered_at",
]

type GeladeneBestellung = PickupOrderLike & {
  id: string
  status?: string | null
  canceled_at?: string | Date | null
  fulfillments?: Array<AbholLieferung | null> | null
}

/** `null`, wenn es die Bestellung nicht gibt. Datenbankfehler werfen. */
export async function ladeAbholLage(
  container: MedusaContainer,
  orderId: string
): Promise<AbholLage | null> {
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const { data } = await query.graph({
    entity: "order",
    fields: ORDER_FIELDS,
    filters: { id: orderId },
  })
  const order = data[0] as unknown as GeladeneBestellung | undefined
  if (!order) return null

  return {
    order_id: order.id,
    abholung: await resolvePickup(query, order, logger),
    status: order.status ?? null,
    canceled_at: order.canceled_at ?? null,
    lieferungen: (order.fulfillments ?? [])
      .filter((f): f is AbholLieferung => Boolean(f?.id))
      .map((f) => ({
        id: f.id,
        created_at: f.created_at ?? null,
        canceled_at: f.canceled_at ?? null,
        shipped_at: f.shipped_at ?? null,
        delivered_at: f.delivered_at ?? null,
      })),
  }
}
