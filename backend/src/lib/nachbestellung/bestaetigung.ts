/**
 * Bestätigungs-Beleg zwischen «Prüfen» und «Bestellen».
 *
 * Die Vorschau liefert einen signierten Beleg über GENAU das, was der
 * Betreiber gesehen hat: Lieferant, Positionen, Gesamtbetrag. Bestellt wird
 * nur mit diesem Beleg — nicht mit Werten, die der Browser frei mitschickt.
 * So kann zwischen Anzeige und Absenden nichts anderes bestellt werden, als
 * bestätigt wurde, und ein Beleg gilt nur 15 Minuten und nur EINMAL
 * (Doppelklick, zweiter Tab).
 *
 * Signiert mit HMAC-SHA256. Schlüssel: NACHBESTELLUNG_SECRET, sonst
 * abgeleitet aus COOKIE_SECRET (in Produktion ohnehin Pflicht).
 */
import { createHmac, randomUUID, timingSafeEqual } from "node:crypto"

import { LIEFERANT_IDS } from "./erkennung"
import { LieferantId, NachbestellFehler, Position, Waehrung } from "./typen"

export const GUELTIGKEIT_MS = 15 * 60 * 1000

export type Beleg = {
  lieferant: LieferantId
  positionen: Position[]
  gesamt: number
  waehrung: Waehrung
  /** Ablaufzeit (ms seit 1970). */
  bis: number
  /** Einmal-Kennung; zugleich Schlüssel im Protokoll. */
  id: string
  /** Medusa-Produkt, von dem aus bestellt wurde — nur fürs Protokoll. */
  product_id?: string
}

function schluessel(env: NodeJS.ProcessEnv): Buffer {
  const basis = env.NACHBESTELLUNG_SECRET?.trim() || env.COOKIE_SECRET?.trim()
  if (!basis) {
    if (env.NODE_ENV === "production") {
      throw new NachbestellFehler("NACHBESTELLUNG_SECRET bzw. COOKIE_SECRET fehlt — Nachbestellung gesperrt.")
    }
    return createHmac("sha256", "jibbit-dev-nur-lokal").update("nachbestellung").digest()
  }
  // Eigener Schlüssel je Zweck — derselbe COOKIE_SECRET signiert sonst auch Cookies.
  return createHmac("sha256", basis).update("jibbit/nachbestellung/beleg/v1").digest()
}

export function stelleBelegAus(
  daten: Omit<Beleg, "bis" | "id">,
  env: NodeJS.ProcessEnv = process.env,
  jetzt = Date.now()
): string {
  const beleg: Beleg = { ...daten, bis: jetzt + GUELTIGKEIT_MS, id: randomUUID() }
  const nutzlast = Buffer.from(JSON.stringify(beleg)).toString("base64url")
  const sig = createHmac("sha256", schluessel(env)).update(nutzlast).digest("base64url")
  return `${nutzlast}.${sig}`
}

export function pruefeBeleg(
  token: string,
  env: NodeJS.ProcessEnv = process.env,
  jetzt = Date.now()
): Beleg {
  const [nutzlast, sig, rest] = token.split(".")
  if (!nutzlast || !sig || rest !== undefined) {
    throw new NachbestellFehler("Ungültiger Bestätigungs-Beleg — bitte neu prüfen.")
  }
  const erwartet = createHmac("sha256", schluessel(env)).update(nutzlast).digest()
  const erhalten = Buffer.from(sig, "base64url")
  if (erhalten.length !== erwartet.length || !timingSafeEqual(erhalten, erwartet)) {
    throw new NachbestellFehler("Ungültiger Bestätigungs-Beleg — bitte neu prüfen.")
  }
  const beleg = JSON.parse(Buffer.from(nutzlast, "base64url").toString("utf8")) as Beleg
  if (!LIEFERANT_IDS.includes(beleg.lieferant) || typeof beleg.gesamt !== "number") {
    throw new NachbestellFehler("Ungültiger Bestätigungs-Beleg — bitte neu prüfen.")
  }
  if (jetzt > beleg.bis) {
    throw new NachbestellFehler(
      "Die Bestätigung ist abgelaufen (15 Minuten) — bitte den Preis beim Lieferanten neu prüfen."
    )
  }
  return beleg
}
