/**
 * Nachbestellung — Ablauf für die Admin-API (src/api/admin/nachbestellung).
 *
 * Schutz gegen Fehlbestellungen, von aussen nach innen:
 *
 *   1. Doppelte Bestätigung im Admin (Widget: Häkchen + Rückfrage).
 *   2. Signierter Einmal-Beleg aus der Vorschau (bestaetigung.ts): bestellt
 *      wird genau, was angezeigt wurde, höchstens einmal, binnen 15 Minuten.
 *   3. Grenzen: Höchstmenge je Position, Höchstbetrag je Bestellung.
 *   4. Je Lieferant läuft höchstens ein Vorgang gleichzeitig.
 *   5. Der Adapter vergleicht den Betrag unmittelbar vor dem Absenden mit dem
 *      bestätigten — weicht er ab, wird nichts bestellt.
 *   6. Modus «probelauf» (Standard): alles bis vor das Absenden.
 *
 * Jeder Versuch landet im Protokoll — auch Fehler und Probeläufe.
 */
import { pruefeBeleg, stelleBelegAus } from "./bestaetigung"
import { NACHBESTELL_LIEFERANTEN } from "./erkennung"
import { adapterFuer, leseKonfig, Modus } from "./konfig"
import { belegBenutzt, schreibeProtokoll } from "./protokoll"
import { FetchFn } from "./sitzung"
import { LieferantId, NachbestellFehler, Position, Warenkorb } from "./typen"

export type VorschauErgebnis = {
  warenkorb: Warenkorb
  modus: Modus
  /** null = Bestellung nicht erlaubt (siehe sperrgrund). */
  beleg: string | null
  sperrgrund: string | null
  gueltig_bis: string | null
}

export type BestellErgebnis = {
  status: "bestellt" | "probelauf"
  bestellnummer: string | null
  gesamt: number
  waehrung: string
  modus: Modus
}

type Umgebung = { env?: NodeJS.ProcessEnv; fetchFn?: FetchFn; protokollDatei?: string }

const laufend = new Map<LieferantId, true>()
const benutzteBelege = new Set<string>()

async function exklusiv<T>(lieferant: LieferantId, f: () => Promise<T>): Promise<T> {
  if (laufend.has(lieferant)) {
    throw new NachbestellFehler(
      `Bei ${NACHBESTELL_LIEFERANTEN[lieferant].name} läuft gerade schon ein Vorgang — bitte kurz warten.`
    )
  }
  laufend.set(lieferant, true)
  try {
    return await f()
  } finally {
    laufend.delete(lieferant)
  }
}

export function pruefePositionen(positionen: Position[], maxMenge: number): Position[] {
  if (!positionen.length) {
    throw new NachbestellFehler("Keine Position angegeben.")
  }
  const gesehen = new Set<string>()
  return positionen.map((p) => {
    const artikelnummer = p.artikelnummer.trim()
    if (!artikelnummer) {
      throw new NachbestellFehler("Artikelnummer fehlt.")
    }
    if (gesehen.has(artikelnummer.toLowerCase())) {
      throw new NachbestellFehler(`Artikelnummer ${artikelnummer} kommt doppelt vor.`)
    }
    gesehen.add(artikelnummer.toLowerCase())
    if (!Number.isInteger(p.menge) || p.menge < 1) {
      throw new NachbestellFehler(`Menge für ${artikelnummer} muss eine ganze Zahl ab 1 sein.`)
    }
    if (p.menge > maxMenge) {
      throw new NachbestellFehler(
        `Menge ${p.menge} für ${artikelnummer} liegt über der Obergrenze von ${maxMenge} ` +
          `(NACHBESTELLUNG_MAX_MENGE) — Tippfehler?`
      )
    }
    return { artikelnummer, menge: p.menge }
  })
}

export async function vorschau(
  eingabe: { lieferant: LieferantId; positionen: Position[]; product_id?: string },
  u: Umgebung = {}
): Promise<VorschauErgebnis> {
  const env = u.env ?? process.env
  const konfig = leseKonfig(env)
  const positionen = pruefePositionen(eingabe.positionen, konfig.maxMenge)
  const adapter = adapterFuer(eingabe.lieferant, env, u.fetchFn)
  if (!adapter) {
    throw new NachbestellFehler(
      `Für ${NACHBESTELL_LIEFERANTEN[eingabe.lieferant].name} sind keine Zugangsdaten eingerichtet ` +
        `(siehe docs/nachbestellung.md).`
    )
  }
  const warenkorb = await exklusiv(eingabe.lieferant, () => adapter.vorbereiten(positionen))

  const sperrgrund =
    warenkorb.gesamt > konfig.maxBetrag
      ? `Der Betrag ${warenkorb.waehrung} ${warenkorb.gesamt.toFixed(2)} liegt über der Obergrenze ` +
        `von ${warenkorb.waehrung} ${konfig.maxBetrag.toFixed(2)} (NACHBESTELLUNG_MAX_BETRAG). ` +
        `Grössere Bestellungen bitte direkt im Shop des Lieferanten.`
      : null
  const beleg = sperrgrund
    ? null
    : stelleBelegAus(
        {
          lieferant: eingabe.lieferant,
          positionen,
          gesamt: warenkorb.gesamt,
          waehrung: warenkorb.waehrung,
          product_id: eingabe.product_id,
        },
        env
      )
  return {
    warenkorb,
    modus: konfig.modus,
    beleg,
    sperrgrund,
    gueltig_bis: beleg ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null,
  }
}

export async function bestellen(
  eingabe: { beleg: string; benutzer?: string },
  u: Umgebung = {}
): Promise<BestellErgebnis> {
  const env = u.env ?? process.env
  const konfig = leseKonfig(env)
  const beleg = pruefeBeleg(eingabe.beleg, env)

  // Einmal-Beleg: zuerst im Speicher (schnell, gegen Doppelklick), dann im
  // Protokoll (übersteht einen Neustart des Backends).
  if (benutzteBelege.has(beleg.id) || (await belegBenutzt(beleg.id, u.protokollDatei))) {
    throw new NachbestellFehler(
      "Diese Bestätigung wurde bereits verwendet — für eine weitere Bestellung bitte neu prüfen."
    )
  }
  benutzteBelege.add(beleg.id)

  if (beleg.gesamt > konfig.maxBetrag) {
    throw new NachbestellFehler("Betrag über der Obergrenze (NACHBESTELLUNG_MAX_BETRAG).")
  }
  const adapter = adapterFuer(beleg.lieferant, env, u.fetchFn)
  if (!adapter) {
    throw new NachbestellFehler(
      `Für ${NACHBESTELL_LIEFERANTEN[beleg.lieferant].name} sind keine Zugangsdaten eingerichtet.`
    )
  }

  const basis = {
    zeit: new Date().toISOString(),
    beleg_id: beleg.id,
    lieferant: beleg.lieferant,
    positionen: beleg.positionen,
    gesamt: beleg.gesamt,
    waehrung: beleg.waehrung,
    benutzer: eingabe.benutzer,
    product_id: beleg.product_id,
  }

  try {
    const ergebnis = await exklusiv(beleg.lieferant, () =>
      adapter.bestellen(beleg.positionen, {
        erwarteterBetrag: beleg.gesamt,
        probelauf: konfig.modus !== "live",
      })
    )
    await schreibeProtokoll(
      {
        ...basis,
        status: ergebnis.status,
        bestellnummer: ergebnis.status === "bestellt" ? ergebnis.bestellnummer : undefined,
      },
      u.protokollDatei
    )
    return {
      status: ergebnis.status,
      bestellnummer: ergebnis.status === "bestellt" ? ergebnis.bestellnummer : null,
      gesamt: ergebnis.gesamt,
      waehrung: beleg.waehrung,
      modus: konfig.modus,
    }
  } catch (e) {
    const unklar = e instanceof NachbestellFehler && e.unklar
    await schreibeProtokoll(
      { ...basis, status: unklar ? "unklar" : "fehler", fehler: (e as Error).message },
      u.protokollDatei
    ).catch(() => undefined)
    throw e
  }
}

/** Nur für Tests: Sperren und benutzte Belege vergessen. */
export function _zuruecksetzen() {
  laufend.clear()
  benutzteBelege.clear()
}
