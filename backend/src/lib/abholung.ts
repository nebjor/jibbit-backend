/**
 * «Wurde abgeholt» setzt das Fulfillment direkt auf «geliefert», ohne Umweg über «versendet»;
 * Medusas Workflow verlangt kein `shipped_at`. Ablauf: docs/abholung-im-laden.md
 * Ohne Medusa-Laufzeit, weil das Admin-Widget diese Datei importiert.
 */

export interface AbholLieferung {
  id: string
  created_at?: string | Date | null
  canceled_at?: string | Date | null
  shipped_at?: string | Date | null
  delivered_at?: string | Date | null
}

export interface AbholLage {
  order_id: string
  /** Nach `resolvePickup` (./pickup.ts). */
  abholung: boolean
  status?: string | null
  canceled_at?: string | Date | null
  lieferungen: AbholLieferung[]
}

export type AbholZustand = "storniert" | "abgeholt" | "offen"

export const MELDUNG_VERSENDET_GESPERRT = "Abholbestellung: bitte «Wurde abgeholt» benutzen."

/**
 * Storniert geht vor. Ein als versendet markiertes Fulfillment (Bestellungen von vor der Sperre)
 * ist noch offen.
 */
export function abholZustand(lieferung: AbholLieferung): AbholZustand {
  if (lieferung.canceled_at) return "storniert"
  if (lieferung.delivered_at) return "abgeholt"
  return "offen"
}

export function offeneAbholungen<T extends AbholLieferung>(lieferungen: readonly T[] | null | undefined): T[] {
  return (lieferungen ?? []).filter((l) => abholZustand(l) === "offen")
}

/** Gibt es keines, ist noch nichts abholbereit. */
export function aktiveLieferungen<T extends AbholLieferung>(lieferungen: readonly T[] | null | undefined): T[] {
  return (lieferungen ?? []).filter((l) => abholZustand(l) !== "storniert")
}

export type AbgeholtEntscheid =
  | { ok: true; lieferung: AbholLieferung }
  | { ok: false; art: "not_allowed" | "not_found"; fehler: string }

export function entscheideAbgeholt(lage: AbholLage, fulfillmentId: string): AbgeholtEntscheid {
  if (!lage.abholung) {
    return {
      ok: false,
      art: "not_allowed",
      fehler:
        "Diese Bestellung wird versendet, nicht abgeholt. Bitte «Als versendet markieren» benutzen.",
    }
  }
  if (lage.canceled_at || lage.status === "canceled") {
    return { ok: false, art: "not_allowed", fehler: "Die Bestellung ist storniert." }
  }
  const lieferung = lage.lieferungen.find((l) => l.id === fulfillmentId)
  if (!lieferung) {
    return {
      ok: false,
      art: "not_found",
      fehler: `Fulfillment ${fulfillmentId} gehört nicht zu dieser Bestellung.`,
    }
  }
  switch (abholZustand(lieferung)) {
    case "storniert":
      return { ok: false, art: "not_allowed", fehler: "Dieses Fulfillment ist storniert." }
    case "abgeholt":
      return { ok: false, art: "not_allowed", fehler: "Dieses Fulfillment ist schon als abgeholt markiert." }
    default:
      return { ok: true, lieferung }
  }
}
