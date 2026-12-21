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
 * Versandbestätigung bzw. Abholbereit-Mail zu einem Fulfillment: laden,
 * rendern, senden. Gebraucht von zwei Subscribern:
 *
 *   - `shipment.created` («Als versendet markieren»): Versandbestätigung.
 *     Bei Abholbestellungen ist «Als versendet markieren» gesperrt
 *     (./abholung-schutz.ts); kommt das Event trotzdem (Sperre liess bei einem
 *     Datenbankfehler durch, ältere Bestellungen), geht die Abholbereit-Mail.
 *   - `order.fulfillment_created` (Fulfillment anlegen, «Artikel erfüllen»):
 *     NUR bei Abholung die Abholbereit-Mail (`onlyPickup`). Beim Versand
 *     geht hier nichts raus — dort ist erst «versendet» das Signal.
 *
 * Beide senden unter demselben Schlüssel `shipping-confirmation:<Fulfillment-ID>`.
 * Das Notification-Modul verschickt zu einem Schlüssel, der schon eine nicht
 * fehlgeschlagene Notification hat, keine zweite (siehe ./notify.ts). Ein
 * `shipment.created` zu einem Abhol-Fulfillment, das schon die
 * Abholbereit-Mail hatte, löst darum keine zweite aus.
 *
 * Nichts hier darf die Aktion im Admin scheitern lassen: Fehler landen im Log.
 */

export interface ShipmentMailRequest {
  fulfillmentId: string | null | undefined
  /** Bestell-ID aus dem Event, falls es eine mitliefert; sonst über die Verknüpfung am Fulfillment. */
  orderId?: string | null
  /** Schalter «Benachrichtigung senden» im Admin, umgekehrt. */
  noNotification?: boolean | null
  /** Name des Events: Präfix im Log und `trigger_type` der Notification. */
  trigger: string
  /** Nur bei Abholung im Laden senden; beim Versand still nichts tun. */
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

// Die Menge steht in `items.detail`; die Lagerartikel braucht es, um bei Sets
// die Stückzahl der Sendung richtig zu rechnen.
const ORDER_FIELDS = [
  "id",
  "display_id",
  "email",
  "items.*",
  "items.detail.*",
  "items.variant.inventory_items.required_quantity",
  "items.variant.inventory_items.inventory.id",
  "shipping_address.*",
  // Abholung im Laden: dann heisst «versendet» hier «abholbereit», siehe ./pickup.ts.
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

  // Bei Abholung heisst das Fulfillment «abholbereit»; die Mail sagt dann das
  // und nicht «unterwegs».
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
    // Zwei Namen für dieselbe Mail, damit das Log sagt, welche es war.
    template: order.pickup ? "pickup-ready" : "shipping-confirmation",
    content,
    trigger,
    resourceId: shipment.id,
    data: { order_id: order.id, fulfillment_id: shipment.id },
    // Ein Schlüssel pro Fulfillment, egal welches Event: Feuert das Event noch
    // einmal oder kommt bei Abholung nach dem Fulfillment doch noch
    // `shipment.created`, geht keine zweite Mail raus.
    idempotencyKey: `shipping-confirmation:${shipment.id}`,
  })
}
