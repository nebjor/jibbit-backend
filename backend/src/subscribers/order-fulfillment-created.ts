import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework/subscribers"
import { OrderWorkflowEvents } from "@medusajs/framework/utils"
import { sendShipmentMail } from "../lib/shipment-mail"

/**
 * Abholbereit-Mail an die Kundin, sobald im Admin für eine Abholbestellung
 * ein Fulfillment angelegt wird («Artikel erfüllen» → «Erfüllung erstellen»).
 * Ein Klick genügt. «Als versendet markieren» gibt es bei Abholbestellungen
 * nicht (gesperrt, ../lib/abholung-schutz.ts); holt die Kundin ab, folgt
 * «Wurde abgeholt» (Widget `abholung`).
 *
 * `order.fulfillment_created` kommt aus Medusas
 * `createOrderFulfillmentWorkflow` mit `order_id`, `fulfillment_id` und
 * `no_notification` (Schalter «Benachrichtigung senden» im Admin, umgekehrt).
 *
 * Bestellungen mit Versand: hier keine Mail. Die Versandbestätigung kommt wie
 * bisher erst mit «Als versendet markieren» (./shipment-created.ts).
 *
 * Beide Subscriber senden unter `shipping-confirmation:<Fulfillment-ID>`; ein
 * `shipment.created` für dasselbe Fulfillment schickt darum keine zweite
 * Abholbereit-Mail. Nichts hier darf das Fulfillment im Admin scheitern lassen.
 */

type OrderFulfillmentCreatedEvent = {
  order_id?: string | null
  fulfillment_id?: string | null
  no_notification?: boolean | null
}

export default async function orderFulfillmentCreatedHandler({
  event: { data },
  container,
}: SubscriberArgs<OrderFulfillmentCreatedEvent>) {
  await sendShipmentMail(container, {
    fulfillmentId: data?.fulfillment_id,
    orderId: data?.order_id,
    noNotification: data?.no_notification,
    trigger: OrderWorkflowEvents.FULFILLMENT_CREATED,
    onlyPickup: true,
  })
}

export const config: SubscriberConfig = {
  event: OrderWorkflowEvents.FULFILLMENT_CREATED,
}
