import type { MedusaContainer } from "@medusajs/framework/types"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"
import type { EmailContent } from "./notify"
import { describeError, sendEmail } from "./notify"
import { resolvePickup } from "./pickup"
import { getShopConfig } from "./shop-config"
import {
  type ShipmentOrderView,
  type ShipmentView,
  renderShippingConfirmation,
} from "./shipping-notification"

/**
 * Gebraucht von zwei Subscribern: `shipment.created` schickt die Versandbestätigung,
 * `order.fulfillment_created` nur bei Abholung die Abholbereit-Mail (`onlyPickup`).
 * Beide senden unter demselben Schlüssel pro Fulfillment, darum geht nie eine zweite Mail raus.
 * Fehler landen im Log und lassen die Aktion im Admin nie scheitern.
 */

export interface ShipmentMailRequest {
  fulfillmentId: string | null | undefined
  /** Fehlt sie im Event, wird sie über das Fulfillment gesucht. */
  orderId?: string | null
  /** Schalter «Benachrichtigung senden» im Admin, umgekehrt. */
  noNotification?: boolean | null
  /** Name des Events, für Log und `trigger_type`. */
  trigger: string
  onlyPickup?: boolean
}

const FULFILLMENT_FIELDS = [
  "id",
  "canceled_at",
  "items.*",
  "labels.*",
  "delivery_address.*",
  "order.id",
]

// Die Menge steht in `items.detail`; die Lagerartikel braucht es für die Stückzahl bei Sets.
const ORDER_FIELDS = [
  "id",
  "display_id",
  "email",
  "items.*",
  "items.detail.*",
  "items.variant.inventory_items.required_quantity",
  "items.variant.inventory_items.inventory.id",
  "shipping_address.*",
  "shipping_methods.*",
  "metadata",
]

type LoadedShipment = ShipmentView & {
  canceled_at?: unknown
  order?: { id?: string | null } | null
}

export async function sendShipmentMail(
  container: MedusaContainer,
  { fulfillmentId, orderId, noNotification, trigger, onlyPickup = false }: ShipmentMailRequest
): Promise<void> {
  const logger = container.resolve(ContainerRegistrationKeys.LOGGER)
  const tag = `[${trigger}]`
  if (!fulfillmentId) {
    logger.warn(`${tag} Event ohne Fulfillment-ID — nichts versendet.`)
    return
  }
  if (noNotification) {
    logger.info(`${tag} Sendung ${fulfillmentId}: Benachrichtigung im Admin abgewählt.`)
    return
  }

  let shipment: LoadedShipment | undefined
  let order: ShipmentOrderView | undefined
  const query = container.resolve(ContainerRegistrationKeys.QUERY)
  try {
    const { data: fulfillments } = await query.graph({
      entity: "fulfillment",
      fields: FULFILLMENT_FIELDS,
      filters: { id: fulfillmentId },
    })
    shipment = fulfillments[0] as unknown as LoadedShipment | undefined
    const linkedOrderId = orderId || shipment?.order?.id
    if (shipment && linkedOrderId) {
      const { data: orders } = await query.graph({
        entity: "order",
        fields: ORDER_FIELDS,
        filters: { id: linkedOrderId },
      })
      order = orders[0] as unknown as ShipmentOrderView | undefined
    }
  } catch (err) {
    logger.error(`${tag} Sendung ${fulfillmentId} nicht geladen: ${describeError(err)}`)
    return
  }
  if (!shipment) {
    logger.error(`${tag} Sendung ${fulfillmentId} nicht gefunden.`)
    return
  }
  if (!order) {
    logger.error(`${tag} Sendung ${fulfillmentId}: keine Bestellung dazu gefunden.`)
    return
  }
  if (shipment.canceled_at) {
    logger.warn(`${tag} Sendung ${fulfillmentId} ist storniert — nichts versendet.`)
    return
  }

  order.pickup = await resolvePickup(query, order, logger)
  if (onlyPickup && !order.pickup) return

  const mailName = order.pickup ? "Abholbereit-Mail" : "Versandbestätigung"
  if (!order.email) {
    logger.warn(`${tag} Bestellung ${order.id} ohne E-Mail — keine ${mailName} versendet.`)
    return
  }

  let content: EmailContent
  try {
    content = renderShippingConfirmation(shipment, order, {
      storeName: getShopConfig().storeName,
    })
  } catch (err) {
    logger.error(`${tag} ${mailName} für ${fulfillmentId} nicht gerendert: ${describeError(err)}`)
    return
  }

  await sendEmail(container, {
    to: order.email,
    template: order.pickup ? "pickup-ready" : "shipping-confirmation",
    content,
    trigger,
    resourceId: shipment.id,
    data: { order_id: order.id, fulfillment_id: shipment.id },
    idempotencyKey: `shipping-confirmation:${shipment.id}`,
  })
}
