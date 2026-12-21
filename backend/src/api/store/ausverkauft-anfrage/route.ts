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
 * POST /store/ausverkauft-anfrage — «Nachbestellung anfragen» auf der
 * Produktseite eines Artikels, dessen Varianten ALLE ausverkauft sind.
 * Unverbindlich: es entsteht keine Bestellung, nur eine Mail an den Betreiber
 * (`ORDER_NOTIFICATION_TO`). Antwort 204 ohne Inhalt.
 *
 * WER FRAGT
 * Angemeldet (Medusa hängt an jede /store-Route `authenticate("customer",
 * …, { allowUnauthenticated: true })`): die Adresse kommt aus dem Konto, ein
 * mitgeschicktes `email` wird ignoriert. Gast: `email` ist Pflicht (400).
 *
 * WAS GEPRÜFT WIRD
 * Die Route lädt den Artikel selbst — Titel, Variante und SKU in der Mail
 * stammen aus der Datenbank, nie aus dem Browser. Unbekannt, nicht
 * veröffentlicht oder nicht im Verkaufskanal des Keys: 404. Variante gehört
 * nicht zum Artikel, oder fehlt bei mehreren Varianten: 400. Ist auch nur
 * EINE Variante vorrätig: 409 — die Storefront zeigt das Formular nur, wenn
 * alles ausverkauft ist; eine Anfrage für Ware an Lager ist eine veraltete
 * Seite oder ein Skript, und so lässt sich über die Route nicht jeder
 * beliebige Artikel in die Inbox schicken.
 *
 * SCHUTZ VOR MAIL-FLUT (in dieser Reihenfolge)
 *  1. Pro Besucher-Adresse höchstens 5 Anfragen pro Stunde — jeder Aufruf
 *     zählt, auch abgelehnte und doppelte. Ohne erkennbare Adresse: 429
 *     (fällt zu, wie beim Produktwunsch).
 *  2. Dieselbe Anfrage (Adresse + Artikel, oder E-Mail + Artikel) innerhalb
 *     von 24 Stunden: 204 wie bei Erfolg, aber KEINE zweite Mail. Für die
 *     Kundin ist ein Doppelklick oder ein zweiter Versuch kein Fehler — der
 *     Betreiber weiss es ja schon —, und ein Skript erfährt nichts.
 *  3. Pro E-Mail-Adresse höchstens 5 Anfragen pro 24 Stunden. Bremst vor allem
 *     ein Konto, das die IP wechselt; bei Gästen ist die Adresse frei gewählt,
 *     dort halten 1. und 4.
 *  4. Für alle zusammen höchstens 20 Mails pro Stunde — selbst viele Adressen
 *     können die Inbox nicht fluten.
 * Dazu die Grenzen im Schema (validators.ts) und in der Storefront ein
 * Honigtopf-Feld. Alle Zähler liegen im Arbeitsspeicher und beginnen beim
 * Neustart von vorn, wie beim Produktwunsch.
 *
 * Datenschutz: Die E-Mail-Adresse steht nie im Log, nur in der Mail.
 */

const PRO_ADRESSE = createRateLimiter(LIMITS.proAdresse)
const PRO_EMAIL = createRateLimiter(LIMITS.proEmail)
const INSGESAMT = createRateLimiter({ ...LIMITS.insgesamt, maxKeys: 1 })
const SCHON_GEMELDET = createDuplikatSperre({ windowMs: LIMITS.duplikatMs })

const ZU_VIELE = "Zu viele Anfragen. Bitte versuche es später noch einmal."

interface AuthContext {
  actor_id?: string
  actor_type?: string
}

type Logger = { info(msg: string): void; warn(msg: string): void; error(msg: string): void }

export async function POST(req: MedusaRequest<PostAusverkauftAnfrageBody>, res: MedusaResponse) {
  const logger = req.scope.resolve(ContainerRegistrationKeys.LOGGER) as Logger
  const query = req.scope.resolve(ContainerRegistrationKeys.QUERY)

  const zuViele = (retryAfterSeconds: number) => {
    res.setHeader("Retry-After", String(retryAfterSeconds))
    res.status(429).json({ message: ZU_VIELE })
  }

  // 1. Pro Besucher-Adresse — vor jedem Datenbankzugriff.
  const adresse = clientKey(req)
  const proAdresse = PRO_ADRESSE.check(adresse)
  if (!proAdresse.allowed) return zuViele(proAdresse.retryAfterSeconds)

  const body = (req as unknown as { validatedBody: PostAusverkauftAnfrageBody }).validatedBody

  // Artikel laden und prüfen.
  const kanaele =
    (req as unknown as { publishable_key_context?: { sales_channel_ids?: string[] } }).publishable_key_context
      ?.sales_channel_ids ?? []
  const produkt = await ladeAnfrageProdukt(query, body.product_id, kanaele)
  if (!produkt || !produkt.variants.length) {
    res.status(404).json({ message: "Diesen Artikel gibt es nicht." })
    return
  }
  const variante = body.variant_id
    ? produkt.variants.find((v) => v.id === body.variant_id)
    : produkt.variants.length === 1
      ? produkt.variants[0]
      : undefined
  if (!variante) {
    res.status(400).json({ message: "Bitte wähle eine Variante dieses Artikels." })
    return
  }
  if (produkt.variants.some((v) => !v.ausverkauft)) {
    res.status(409).json({ message: "Dieser Artikel ist wieder verfügbar." })
    return
  }

  // Wer fragt? Angemeldet: Adresse aus dem Konto, nie aus dem Body.
  const auth = (req as unknown as { auth_context?: AuthContext }).auth_context
  let email: string | undefined
  let kunde: { id: string; name?: string } | undefined
  if (auth?.actor_type === "customer" && auth.actor_id) {
    const { data } = await query.graph({
      entity: "customer",
      fields: ["id", "email", "first_name", "last_name"],
      filters: { id: auth.actor_id },
    })
    const c = (data as Array<Record<string, any>>)[0]
    if (!c?.email) {
      res.status(401).json({ message: "Bitte melde dich neu an." })
      return
    }
    email = String(c.email)
    const name = [c.first_name, c.last_name].filter(Boolean).join(" ").trim()
    kunde = { id: String(c.id), ...(name ? { name } : {}) }
  } else {
    email = body.email
    if (!email) {
      res.status(400).json({ message: "Bitte gib deine E-Mail-Adresse an." })
      return
    }
  }
  const emailKey = email.toLowerCase()

  // 2. Dieselbe Anfrage schon gemeldet? So tun, als wäre alles gut.
  const duplikatKeys = [`a:${adresse}:${produkt.id}`, `e:${emailKey}:${produkt.id}`]
  if (duplikatKeys.some((k) => SCHON_GEMELDET.gesehen(k))) {
    logger.info(`[ausverkauft-anfrage] doppelt, keine Mail (${produkt.id})`)
    res.status(204).end()
    return
  }

  // 3. Pro E-Mail-Adresse, 4. für alle zusammen.
  const proEmail = PRO_EMAIL.check(emailKey)
  if (!proEmail.allowed) return zuViele(proEmail.retryAfterSeconds)
  const insgesamt = INSGESAMT.check("alle")
  if (!insgesamt.allowed) {
    logger.warn("[ausverkauft-anfrage] Obergrenze für alle erreicht")
    return zuViele(insgesamt.retryAfterSeconds)
  }

  const content = renderAusverkauftAnfrage({
    produkt: { id: produkt.id, title: produkt.title, handle: produkt.handle },
    variante: { id: variante.id, title: variante.title, sku: variante.sku },
    mehrereVarianten: produkt.variants.length > 1,
    menge: body.menge,
    email,
    ...(kunde ? { kunde } : {}),
  })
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
  duplikatKeys.forEach((k) => SCHON_GEMELDET.merken(k))
  logger.info(`[ausverkauft-anfrage] gesendet (${produkt.id})`)
  res.status(204).end()
}
