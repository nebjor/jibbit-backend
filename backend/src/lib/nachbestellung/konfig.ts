/**
 * Konfiguration der Nachbestellung aus der Umgebung.
 *
 * ZUGANGSDATEN gehören NUR in die .env auf dem Server (docker-compose reicht
 * sie an den medusa-Container durch). Dieses Repository ist öffentlich — nie
 * Werte in Code, Tests oder Doku eintragen.
 *
 * MODUS: Standard ist «probelauf». Dann läuft alles bis unmittelbar vor das
 * Absenden, und der Lieferanten-Warenkorb wird wieder geleert. Echte
 * Bestellungen gibt es erst mit NACHBESTELLUNG_MODUS=live — und das soll erst
 * gesetzt werden, wenn ein Probelauf bei diesem Lieferanten sauber durchlief.
 */
import { HemagnovaAdapter } from "./hemagnova"
import { KnistermannAdapter } from "./knistermann"
import { FetchFn } from "./sitzung"
import { LieferantenAdapter, LieferantId } from "./typen"

export type Modus = "probelauf" | "live"

export type NachbestellKonfig = {
  modus: Modus
  /** Höchstbetrag je Bestellung in der Währung des Lieferanten. */
  maxBetrag: number
  /** Höchstmenge je Position — fängt Tippfehler wie 2000 statt 20. */
  maxMenge: number
}

export function leseKonfig(env: NodeJS.ProcessEnv = process.env): NachbestellKonfig {
  const zahl = (wert: string | undefined, standard: number) => {
    const n = Number(wert)
    return wert?.trim() && Number.isFinite(n) && n > 0 ? n : standard
  }
  return {
    modus: env.NACHBESTELLUNG_MODUS?.trim().toLowerCase() === "live" ? "live" : "probelauf",
    maxBetrag: zahl(env.NACHBESTELLUNG_MAX_BETRAG, 1500),
    maxMenge: zahl(env.NACHBESTELLUNG_MAX_MENGE, 500),
  }
}

/** Welche Lieferanten haben Zugangsdaten? (Nur Namen, nie Werte.) */
export function eingerichtet(env: NodeJS.ProcessEnv = process.env): Record<LieferantId, boolean> {
  const da = (n: string) => Boolean(env[n]?.trim())
  return {
    hemagnova: da("HEMAGNOVA_EMAIL") && da("HEMAGNOVA_PASSWORT"),
    knistermann: da("KNISTERMANN_EMAIL") && da("KNISTERMANN_PASSWORT"),
  }
}

export function adapterFuer(
  id: LieferantId,
  env: NodeJS.ProcessEnv = process.env,
  fetchFn: FetchFn = fetch
): LieferantenAdapter | null {
  if (!eingerichtet(env)[id]) {
    return null
  }
  switch (id) {
    case "hemagnova":
      return new HemagnovaAdapter(
        {
          url: env.HEMAGNOVA_URL?.trim() || "https://shop.hemagnova.ch",
          email: env.HEMAGNOVA_EMAIL!.trim(),
          passwort: env.HEMAGNOVA_PASSWORT!,
          versandart: env.HEMAGNOVA_VERSANDART?.trim() || undefined,
          zahlart: env.HEMAGNOVA_ZAHLART?.trim() || undefined,
        },
        fetchFn
      )
    case "knistermann":
      return new KnistermannAdapter(
        {
          url: env.KNISTERMANN_URL?.trim() || "https://shop.knistermann.de",
          email: env.KNISTERMANN_EMAIL!.trim(),
          passwort: env.KNISTERMANN_PASSWORT!,
        },
        fetchFn
      )
  }
}
