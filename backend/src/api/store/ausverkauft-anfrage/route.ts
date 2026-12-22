import { MedusaRequest, MedusaResponse } from "@medusajs/framework/http"
import { ContainerRegistrationKeys } from "@medusajs/framework/utils"

import {
  AUSVERKAUFT_ANFRAGE_LIMITS as LIMITS,
  AUSVERKAUFT_ANFRAGE_TEMPLATE,
  createDuplikatSperre,
  ladeAnfrageProdukt,
  renderAusverkauftAnfrage,
} from "../../../lib/ausverkauft-anfrage"
import { clientKey } from "../../../lib/client-key"
import { sendEmail } from "../../../lib/notify"
import { orderNotificationRecipients } from "../../../lib/order-notification"
import { createRateLimiter } from "../../../lib/rate-limit"
import { PostAusverkauftAnfrageBody } from "./validators"

/**
 * POST /store/ausverkauft-anfrage — jemand möchte einen ausverkauften Artikel
 * wieder haben. Schickt dem Betreiber eine Mail ohne Angaben zur Person.
 *
 * Gegen Mail-Flut, Zähler im Arbeitsspeicher: pro Besucher-Adresse und
 * insgesamt begrenzt (429), derselbe Klick binnen 24 Stunden gibt 204 ohne
 * zweite Mail. Ist eine Variante vorrätig, 409: sonst liesse sich jeder
 * beliebige Artikel in die Inbox schicken.
 */

const PRO_ADRESSE = createRateLimiter(LIMITS.proAdresse)
const INSGESAMT = createRateLimiter({ ...LIMITS.insgesamt, maxKeys: 1 })
const SCHON_GEMELDET = createDuplikatSperre({ windowMs: LIMITS.duplikatMs })

const ZU_VIELE = "Zu viele Anfragen. Bitte versuche es später noch einmal."

type Logger = { info(msg: string): void; warn(msg: string): void; error(msg: string): void }

export async function POST(req: MedusaRequest<PostAusverkauftAnfrageBody>, res: MedusaResponse) {
  const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER) as Logger
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)

  const zuViele = (retryAfterSeconds: number) => {
    res.setHeader("Retry-After", String(retryAfterSeconds))
    res.status(429).json({ message: ZU_VIELE })
  }

  // Vor jedem Datenbankzugriff.
  const adresse = clientKey(req)
  const proAdresse = PRO_ADRESSE.check(adresse)
  if (!proAdresse.allowed) return zuViele(proAdresse.retryAfterSeconds)

  const body = (req as unknown as { validatedBody: PostAusverkauftAnfrageBody }).validatedBody

  const kanaele =
    (req as unknown as { publishable_key_context?: { sales_channel_ids?: string[] } }).publishable_key_context
      ?.sales_channel_ids ?? []
  const produkt = await ladeAnfrageProdukt(query, body.product_id, kanaele)
  if (!produkt || !produkt.variants.length) {
    res.status(404).json({ message: "Diesen Artikel gibt es nicht." })
    return
  }
  if (produkt.variants.some((v) => !v.ausverkauft)) {
    res.status(409).json({ message: "Dieser Artikel ist wieder verfügbar." })
    return
  }

  const duplikatKey = `${adresse}:${produkt.id}`
  if (SCHON_GEMELDET.gesehen(duplikatKey)) {
    logger.info(`[ausverkauft-anfrage] doppelt, keine Mail (${produkt.id})`)
    res.status(204).end()
    return
  }

  const insgesamt = INSGESAMT.check("alle")
  if (!insgesamt.allowed) {
    logger.warn("[ausverkauft-anfrage] Obergrenze für alle erreicht")
    return zuViele(insgesamt.retryAfterSeconds)
  }

  const content = renderAusverkauftAnfrage(produkt)
  const empfaenger = orderNotificationRecipients(process.env.ORDER_NOTIFICATION_TO)

  const mails = await Promise.all(
    empfaenger.map((to) =>
      sendEmail(req.scope, {
        to,
        template: AUSVERKAUFT_ANFRAGE_TEMPLATE,
        content,
        trigger: "ausverkauft-anfrage",
        resourceId: produkt.id,
      })
    )
  )

  if (!mails.some(Boolean)) {
    logger.error(`[ausverkauft-anfrage] nicht versendet (${produkt.id})`)
    res.status(502).json({ message: "Die Anfrage konnte gerade nicht zugestellt werden." })
    return
  }
  SCHON_GEMELDET.merken(duplikatKey)
  logger.info(`[ausverkauft-anfrage] gesendet (${produkt.id})`)
  res.status(204).end()
}
