/**
 * Welcher Lieferanten-Eintrag eines Produkts (product.metadata.suppliers,
 * siehe lib/nachschub.ts) lässt sich automatisch nachbestellen?
 *
 * Rein und ohne Node-Importe — das Admin-Widget bündelt diese Datei mit.
 */
import type { Lieferant } from "../nachschub"
import type { LieferantId, Waehrung } from "./typen"

export const NACHBESTELL_LIEFERANTEN: Record<
  LieferantId,
  { name: string; waehrung: Waehrung; host: string; land: "CH" | "DE"; muster: RegExp }
> = {
  hemagnova: {
    name: "Hemag Nova",
    waehrung: "CHF",
    host: "shop.hemagnova.ch",
    land: "CH",
    muster: /hemag/i,
  },
  knistermann: {
    name: "Knistermann",
    waehrung: "EUR",
    host: "shop.knistermann.de",
    land: "DE",
    muster: /knistermann/i,
  },
}

export const LIEFERANT_IDS = Object.keys(NACHBESTELL_LIEFERANTEN) as LieferantId[]

/** Am Host der Produktadresse erkennen, sonst am Namen. */
export function erkenneLieferant(l: Pick<Lieferant, "name" | "url">): LieferantId | null {
  if (l.url) {
    try {
      const host = new URL(l.url).host.toLowerCase()
      for (const id of LIEFERANT_IDS) {
        // shop.hemagnova.ch, www.hemagnova.ch und hemagnova.ch zählen gleich.
        const domain = NACHBESTELL_LIEFERANTEN[id].host.split(".").slice(-2).join(".")
        if (host === domain || host.endsWith(`.${domain}`)) {
          return id
        }
      }
    } catch {
      // ungültige Adresse — Name entscheidet
    }
  }
  return LIEFERANT_IDS.find((id) => NACHBESTELL_LIEFERANTEN[id].muster.test(l.name)) ?? null
}

export type Nachbestellbar = {
  lieferant: LieferantId
  name: string
  artikelnummer: string
}

/** Nur Einträge mit erkanntem Lieferanten UND Artikelnummer. */
export function nachbestellbareEintraege(lieferanten: Lieferant[]): Nachbestellbar[] {
  const ergebnis: Nachbestellbar[] = []
  for (const l of lieferanten) {
    const id = erkenneLieferant(l)
    if (id && l.artikelnummer) {
      ergebnis.push({ lieferant: id, name: l.name, artikelnummer: l.artikelnummer })
    }
  }
  return ergebnis
}
