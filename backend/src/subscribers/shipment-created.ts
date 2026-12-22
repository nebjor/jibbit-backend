import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework/subscribers"
import { sendShipmentMail } from "../lib/shipment-mail"

/**
 * `id` ist die ID des Fulfillments, nicht der Bestellung.
 * Bei Abholung ist «Als versendet markieren» gesperrt (../lib/abholung-schutz.ts). Kommt das Event
 * trotzdem, verhindert der gemeinsame Schlüssel eine zweite Abholbereit-Mail. Eine verpasste holt
 * dieser Weg nicht nach, siehe docs/abholung-im-laden.md.
 */

type ShipmentCreatedEvent = {
  id: string
  no_notification?: boolean | null
}

export default async function shipmentCreatedHandler({
  event: { data },
  container,
}: SubscriberArgs<ShipmentCreatedEvent>) {
  await sendShipmentMail(container, {
    fulfillmentId: data?.id,
    noNotification: data?.no_notification,
    trigger: "shipment.created",
  })
}

export const config: SubscriberConfig = {
  event: "shipment.created",
}
