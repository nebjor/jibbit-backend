/**
 * Nachbestellung beim Grosshändler — gemeinsame Typen.
 *
 * Ein Adapter kapselt GENAU EINEN Lieferanten-Shop. Er kennt dessen Login,
 * Warenkorb und Kasse und sonst nichts: kein Medusa, keine Datenbank, kein
 * process.env. Zugangsdaten und fetch werden hineingereicht. So lassen sich
 * die Adapter mit gefälschten Antworten testen — und später auch ausserhalb
 * des Backends wiederverwenden.
 *
 * Ablauf (siehe docs/nachbestellung.md):
 *
 *   1. vorbereiten(): einloggen, prüfen, dass der Lieferanten-Warenkorb leer
 *      ist, die Positionen hineinlegen, den ECHTEN Betrag samt Versand
 *      auslesen — und den Warenkorb danach wieder leeren. Der Betreiber sieht
 *      so genau den Betrag, den der Lieferant verrechnen würde.
 *   2. bestellen(): dasselbe noch einmal; stimmt der Betrag mit dem
 *      bestätigten überein, wird die Bestellung abgeschickt. Im Probelauf
 *      endet es kurz davor, und der Warenkorb wird wieder geleert.
 *
 * Ein Warenkorb, der schon Artikel enthält, wird NIE angefasst: das wären
 * Positionen, die der Betreiber von Hand gesammelt hat — sie würden sonst
 * stillschweigend mitbestellt oder gelöscht.
 */

export type LieferantId = "hemagnova" | "knistermann"

export type Waehrung = "CHF" | "EUR"

export type Position = {
  /** Artikelnummer beim Lieferanten (Hemag: SKU, Knistermann: Produktnummer). */
  artikelnummer: string
  menge: number
}

export type WarenkorbPosition = Position & {
  name: string
  /** Stückpreis laut Lieferanten-Warenkorb; null = nicht lesbar. */
  stueckpreis: number | null
  zeilensumme: number | null
}

export type Warenkorb = {
  lieferant: LieferantId
  waehrung: Waehrung
  positionen: WarenkorbPosition[]
  zwischensumme: number | null
  versand: number | null
  /**
   * Der Betrag, den der Lieferant verrechnet. Ohne lesbaren Gesamtbetrag gibt
   * es keine Bestellung — bestätigt wird immer eine konkrete Zahl.
   */
  gesamt: number
  versandart: string | null
  zahlart: string | null
  /** Hinweise des Lieferanten-Shops (Mindermengenzuschlag, Lieferzeit, …). */
  hinweise: string[]
}

export type Bestellergebnis =
  | { status: "bestellt"; bestellnummer: string; gesamt: number }
  | { status: "probelauf"; gesamt: number }

export interface LieferantenAdapter {
  readonly id: LieferantId
  readonly name: string
  readonly waehrung: Waehrung
  vorbereiten(positionen: Position[]): Promise<Warenkorb>
  bestellen(
    positionen: Position[],
    optionen: { erwarteterBetrag: number; probelauf: boolean }
  ): Promise<Bestellergebnis>
}

/**
 * Fehler, die der Betreiber im Admin zu sehen bekommt — deutsch, ohne
 * Zugangsdaten, mit einem Hinweis, was zu tun ist.
 *
 * `unklar` heisst: der Absende-Schritt wurde ausgelöst, aber die Antwort war
 * nicht eindeutig. Dann wird NIE automatisch wiederholt (Doppelbestellung!),
 * sondern der Betreiber muss im Lieferantenkonto nachsehen.
 */
export class NachbestellFehler extends Error {
  constructor(
    message: string,
    readonly unklar = false
  ) {
    super(message)
    this.name = "NachbestellFehler"
  }
}

/** Zwei Beträge gelten als gleich, wenn sie auf den Rappen/Cent übereinstimmen. */
export function gleicherBetrag(a: number, b: number): boolean {
  return Math.abs(Math.round(a * 100) - Math.round(b * 100)) === 0
}
