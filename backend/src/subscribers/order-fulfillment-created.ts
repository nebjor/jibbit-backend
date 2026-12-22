import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework/subscribers"
import { OrderWorkflowEvents } from "@medusajs/framework/utils"
import { sendShipmentMail } from "../lib/shipment-mail"

/**
 * Abholbereit-Mail, sobald für eine Abholbestellung ein Fulfillment angelegt wird. Bei Versand geht
 * hier nichts raus, dort kommt die Mail erst mit «Als versendet markieren» (./shipment-created.ts).
 * Ablauf: docs/abholung-im-laden.md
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
