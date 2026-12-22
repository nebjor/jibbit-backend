/**
 * Welche Preiszeile gilt, wertet Medusa aus (`calculatePrices`), wie im Warenkorb. Die Route fragt
 * für jede Menge, bei der sich der Preis ändern kann, den berechneten Preis ab; so weicht die
 * Anzeige nie von der Abrechnung ab.
 * Diese Mengen stammen aus allen rohen Preiszeilen, auch aus Listen, die für Gäste nicht gelten.
 * Das verrät nichts: Beträge daraus werden nie übernommen, und gleiche Nachbarpreise verschmilzt
 * `tiersFromProbes`.
 */

export type QuantityRow = {
  min_quantity?: number | string | null
  max_quantity?: number | string | null
}

/** Was kostet die Variante bei Menge q? */
export type Probe = {
  quantity: number
  amount: number | null
  original_amount?: number | null
  currency_code: string | null
}

export type Tier = {
  min_quantity: number
  max_quantity: number | null
  amount: number
  /** Höher als amount heisst Aktion. */
  original_amount: number
  currency_code: string
}

/**
 * Jede Menge kostet eine Abfrage. Bei absurden Daten fehlen lieber die hintersten Stufen, als dass
 * die Route zum Denial-of-Service-Vektor wird.
 */
export const MAX_PROBES = 30

/**
 * Preislisten mit einer Regel, deren Attribut dieser anonyme Request nicht sendet (vor allem
 * `customer.groups.id`, Händlerpreise).
 * Zweiter Riegel neben dem Gast-Marker in route.ts: Medusa prüft die Regeln einer Preisliste nur,
 * wenn der Kontext ausser `quantity` und `currency_code` weitere Attribute enthält
 * (@medusajs/pricing, repositories/pricing.js, `hasComplexContext`). Lieber den regulären Preis
 * zeigen als Händlerpreise.
 */
export function restrictedPriceListIds(
  priceLists: { id: string; price_list_rules?: { attribute: string }[] | null }[],
  sentAttributes: string[]
): Set<string> {
  const sent = new Set(sentAttributes)
  const restricted = new Set<string>()
  for (const pl of priceLists) {
    const rules = pl.price_list_rules ?? []
    if (rules.some((r) => !sent.has(r.attribute))) {
      restricted.add(pl.id)
    }
  }
  return restricted
}

/** Auch `max_quantity + 1`: Dort endet eine Zeile, ohne dass zwingend eine neue beginnt. */
export function collectQuantityBreakpoints(
  rows: QuantityRow[],
  cap: number = MAX_PROBES
): number[] {
  const breakpoints = new Set<number>([1])

  for (const row of rows) {
    const min = Number(row.min_quantity ?? 1)
    if (Number.isFinite(min) && min >= 1) {
      breakpoints.add(min)
    }
    if (row.max_quantity !== null && row.max_quantity !== undefined) {
      const afterMax = Number(row.max_quantity) + 1
      if (Number.isFinite(afterMax) && afterMax >= 1) {
        breakpoints.add(afterMax)
      }
    }
  }

  return [...breakpoints].sort((a, b) => a - b).slice(0, cap)
}

/**
 * Gleiche Nachbarbeträge werden eine Stufe; eine Lücke ohne gültigen Preis schliesst die laufende
 * Stufe.
 */
export function tiersFromProbes(
  probes: Probe[],
  fallbackCurrency: string
): Tier[] {
  const sorted = [...probes].sort((a, b) => a.quantity - b.quantity)
  const tiers: Tier[] = []
  let current: Tier | null = null

  for (const probe of sorted) {
    if (probe.amount === null) {
      if (current) {
        current.max_quantity = probe.quantity - 1
      }
      current = null
      continue
    }
    const original = probe.original_amount ?? probe.amount
    if (current && current.amount === probe.amount && current.original_amount === original) {
      continue
    }
    if (current) {
      current.max_quantity = probe.quantity - 1
    }
    current = {
      min_quantity: probe.quantity,
      max_quantity: null,
      amount: probe.amount,
      original_amount: original,
      currency_code: probe.currency_code ?? fallbackCurrency,
    }
    tiers.push(current)
  }

  return tiers
}
