/**
 * Bewusst nicht `cancelOrderWorkflow`: Der bricht bei einer versandten Lieferung ab und erstattet
 * erfasste Zahlungen immer zurück. Der Workflow bestellung-loeschen setzt die Einzelschritte selbst
 * zusammen, diese Datei entscheidet, welche gelten.
 * Weich gelöscht: Die Bestellung verschwindet aus Listen und Berichten, die Zeilen bleiben in der
 * Datenbank.
 */

/** `inventory_item_id` ist null bei Artikeln ohne Bestandsführung. */
export type LieferPosition = {
  line_item_id: string
  inventory_item_id: string | null
  quantity: number
}

export type LieferungSicht = {
  id: string
  location_id: string | null
  canceled_at: string | Date | null
  shipped_at: string | Date | null
  items: LieferPosition[]
}

export type ZahlungSicht = {
  id: string
  erfasst: number
  erstattet: number
  currency_code: string | null
}

export type BestellLage = {
  id: string
  display_id: number
  status: string
  line_item_ids: string[]
  lieferungen: LieferungSicht[]
  zahlungen: ZahlungSicht[]
}

export type LoeschOptionen = {
  bestaetigung: string
  zahlung_erstatten: boolean
  ware_zurueck_ins_lager: boolean
}

export type LagerRueckbuchung = {
  inventory_item_id: string
  location_id: string
  menge: number
}

export type LoeschPlan = {
  order_id: string
  display_id: number
  /** Nicht versandt und nicht storniert. */
  lieferungen_stornieren: string[]
  /** Bleiben als Datensatz, die Ware ist beim Kunden. */
  lieferungen_versandt: string[]
  /** Nur mit `ware_zurueck_ins_lager`. */
  lager_zurueckbuchen: LagerRueckbuchung[]
  /** Ohne Erfassung. */
  zahlungen_abbrechen: string[]
  /** Leer ohne Häkchen. */
  erstattungen: { payment_id: string; amount: number }[]
  erstattung_betrag: number
  /** Bleibt beim Shop. */
  nicht_erstattet_betrag: number
  currency_code: string | null
  line_item_ids: string[]
  hinweise: string[]
}

export type LoeschEntscheid = { ok: true; plan: LoeschPlan } | { ok: false; fehler: string }

const rappen = (n: number) => Math.round(n * 100) / 100

export function istStorniert(lage: Pick<BestellLage, "status">): boolean {
  return lage.status === "canceled"
}

/**
 * Verweigert wird nur, wenn die Bestätigung nicht der Bestellnummer entspricht. Alle Folgen stehen
 * im Plan.
 */
export function entscheideBestellungLoeschen(
  lage: BestellLage,
  optionen: LoeschOptionen
): LoeschEntscheid {
  const erwartet = String(lage.display_id)
  if (optionen.bestaetigung.trim().replace(/^#/, "") !== erwartet) {
    return {
      ok: false,
      fehler: `Bestätigung stimmt nicht: Zum Löschen muss die Bestellnummer ${erwartet} eingegeben werden.`,
    }
  }

  const aktiv = lage.lieferungen.filter((l) => !l.canceled_at)
  const versandt = aktiv.filter((l) => l.shipped_at)
  // Bei einer stornierten Bestellung verweigert Medusa das Stornieren einer Lieferung.
  const offen = istStorniert(lage) ? [] : aktiv.filter((l) => !l.shipped_at)

  const lager = new Map<string, LagerRueckbuchung>()
  if (optionen.ware_zurueck_ins_lager) {
    for (const l of versandt) {
      if (!l.location_id) continue
      for (const p of l.items) {
        if (!p.inventory_item_id || p.quantity <= 0) continue
        const key = `${p.inventory_item_id}|${l.location_id}`
        const alt = lager.get(key)
        if (alt) alt.menge += p.quantity
        else {
          lager.set(key, {
            inventory_item_id: p.inventory_item_id,
            location_id: l.location_id,
            menge: p.quantity,
          })
        }
      }
    }
  }

  const zahlungen_abbrechen = lage.zahlungen.filter((z) => z.erfasst <= 0).map((z) => z.id)
  const erstattbar = rappen(
    lage.zahlungen.reduce((s, z) => s + Math.max(0, z.erfasst - z.erstattet), 0)
  )
  const erstattungen = optionen.zahlung_erstatten
    ? lage.zahlungen
        .map((z) => ({ payment_id: z.id, amount: rappen(z.erfasst - z.erstattet) }))
        .filter((e) => e.amount > 0)
    : []
  const erstattung_betrag = rappen(erstattungen.reduce((s, e) => s + e.amount, 0))
  const nicht_erstattet_betrag = optionen.zahlung_erstatten ? 0 : erstattbar

  const hinweise: string[] = []
  if (versandt.length > 0 && !optionen.ware_zurueck_ins_lager) {
    hinweise.push(
      "Versandte Ware wird nicht ins Lager zurückgebucht; der Bestand bleibt unverändert."
    )
  }
  if (optionen.ware_zurueck_ins_lager && versandt.length === 0) {
    hinweise.push("Es gibt keine versandte Lieferung; nichts wird ins Lager zurückgebucht.")
  }
  if (nicht_erstattet_betrag > 0) {
    hinweise.push(
      "Die Zahlung wird nicht zurückerstattet. Das Geld bleibt beim Shop; gelöscht wird nur die Bestellung."
    )
  }

  return {
    ok: true,
    plan: {
      order_id: lage.id,
      display_id: lage.display_id,
      lieferungen_stornieren: offen.map((l) => l.id),
      lieferungen_versandt: versandt.map((l) => l.id),
      lager_zurueckbuchen: [...lager.values()],
      zahlungen_abbrechen,
      erstattungen,
      erstattung_betrag,
      nicht_erstattet_betrag,
      currency_code: lage.zahlungen[0]?.currency_code ?? null,
      line_item_ids: lage.line_item_ids,
      hinweise,
    },
  }
}
