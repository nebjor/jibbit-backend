/**
 * «Wurde abgeholt» — Abschluss einer Abholbestellung im Admin.
 *
 * Ablauf bei Abholung im Laden (docs/abholung-im-laden.md):
 *
 *   1. Fulfillment anlegen → Abholbereit-Mail (subscribers/order-fulfillment-created.ts).
 *   2. Kundin holt ab → «Wurde abgeholt» (Widget `abholung`, Route
 *      POST /admin/orders/:id/abholung/:fulfillment_id/abgeholt). Das setzt das
 *      Fulfillment mit Medusas eigenem `markOrderFulfillmentAsDeliveredWorkflow`
 *      auf «geliefert» — ohne Umweg über «versendet»: Der Workflow verlangt
 *      kein `shipped_at`, nur ein erfülltes, nicht storniertes, noch nicht
 *      geliefertes Fulfillment.
 *
 * «Als versendet markieren» ist bei Abholbestellungen gesperrt
 * (./abholung-schutz.ts) und im Dashboard ausgeblendet.
 *
 * Diese Datei ist rein (keine Medusa-Laufzeit): Das Admin-Widget importiert sie
 * mit. Laden aus der Datenbank: ./abholung-daten.ts.
 */

/** Ein Fulfillment, so weit es für die Abholung zählt. */
export interface AbholLieferung {
  id: string
  created_at?: string | Date | null
  canceled_at?: string | Date | null
  shipped_at?: string | Date | null
  delivered_at?: string | Date | null
}

export interface AbholLage {
  order_id: string
  /** Nach `resolvePickup` (./pickup.ts), nicht geraten. */
  abholung: boolean
  status?: string | null
  canceled_at?: string | Date | null
  lieferungen: AbholLieferung[]
}

export type AbholZustand = "storniert" | "abgeholt" | "offen"

export const MELDUNG_VERSENDET_GESPERRT = "Abholbestellung: bitte «Wurde abgeholt» benutzen."

/**
 * Storniert geht vor; ein geliefertes Fulfillment ist abgeholt. Ein schon als
 * versendet markiertes (ältere Bestellungen von vor der Sperre) ist noch offen —
 * «Wurde abgeholt» geht dort genauso.
 */
export function abholZustand(lieferung: AbholLieferung): AbholZustand {
  if (lieferung.canceled_at) return "storniert"
  if (lieferung.delivered_at) return "abgeholt"
  return "offen"
}

/** Fulfillments, für die «Wurde abgeholt» angeboten wird. */
export function offeneAbholungen<T extends AbholLieferung>(lieferungen: readonly T[] | null | undefined): T[] {
  return (lieferungen ?? []).filter((l) => abholZustand(l) === "offen")
}

/** Nicht stornierte Fulfillments — gibt es keines, ist noch nichts abholbereit. */
export function aktiveLieferungen<T extends AbholLieferung>(lieferungen: readonly T[] | null | undefined): T[] {
  return (lieferungen ?? []).filter((l) => abholZustand(l) !== "storniert")
}

export type AbgeholtEntscheid =
  | { ok: true; lieferung: AbholLieferung }
  | { ok: false; art: "not_allowed" | "not_found"; fehler: string }

/** Darf dieses Fulfillment als abgeholt markiert werden? */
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
