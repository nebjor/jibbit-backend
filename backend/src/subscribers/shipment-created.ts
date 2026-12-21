import type { SubscriberArgs, SubscriberConfig } from "@medusajs/framework/subscribers"
import { sendShipmentMail } from "../lib/shipment-mail"

/**
 * Versandbestätigung an die Kundin, sobald ein Fulfillment im Admin als
 * versendet markiert wird.
 *
 * `shipment.created` kommt aus Medusas `createOrderShipmentWorkflow`; `id` ist
 * die ID des FULFILLMENTS, nicht der Bestellung. `no_notification` ist der
 * Schalter «Benachrichtigung senden» im Admin, umgekehrt. Nichts hier darf das
 * Versenden im Admin scheitern lassen.
 *
 * Abholung im Laden: Die Abholbereit-Mail geht schon beim Anlegen des
 * Fulfillments raus (./order-fulfillment-created.ts). «Als versendet markieren»
 * ist bei Abholbestellungen gesperrt (../lib/abholung-schutz.ts), abgeschlossen
 * wird mit «Wurde abgeholt». Kommt `shipment.created` trotzdem (die Sperre
 * lässt bei einem Datenbankfehler durch), verhindert derselbe Schlüssel
 * `shipping-confirmation:<Fulfillment-ID>` eine zweite Abholbereit-Mail.
 * Eine verpasste Abholbereit-Mail holt dieser Weg NICHT mehr nach, siehe
 * docs/abholung-im-laden.md. Laden, Rendern und Senden: ../lib/shipment-mail.ts.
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
