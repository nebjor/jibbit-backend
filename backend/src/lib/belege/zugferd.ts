/**
 * E-Rechnung im PDF (ZUGFeRD 2.x / Factur-X / XRechnung, Syntax «CII»).
 *
 * Deutsche Lieferanten hängen die Rechnung oft zusätzlich als XML an das PDF
 * an. Dann sind alle Felder samt Positionen exakt maschinenlesbar.
 * Gelesen wird gezielt über Elementnamen (Namensraum-Präfix egal); ein voller
 * XML-Parser wäre für die paar Felder unverhältnismässig. Rein.
 */
import { runde, WAEHRUNGEN, type BelegDaten, type MwstZeile, type Position, type Waehrung } from "./typen"

export function istCiiXml(xml: string): boolean {
  return /<(\w+:)?(CrossIndustryInvoice|CrossIndustryDocument)\b/.test(xml)
}

function entities(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Number(d)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
}

function muster(name: string): RegExp {
  return new RegExp(`<(?:\\w+:)?${name}\\b([^>]*)>([\\s\\S]*?)</(?:\\w+:)?${name}>`, "g")
}

/** Inhalte aller Elemente mit diesem Namen. */
export function bloecke(xml: string, name: string): { attr: string; inhalt: string }[] {
  return [...xml.matchAll(muster(name))].map((m) => ({ attr: m[1], inhalt: m[2] }))
}

function block(xml: string | undefined, ...pfad: string[]): string | undefined {
  let aktuell = xml
  for (const name of pfad) {
    if (aktuell === undefined) return undefined
    aktuell = bloecke(aktuell, name)[0]?.inhalt
  }
  return aktuell
}

function text(xml: string | undefined, ...pfad: string[]): string | null {
  const b = block(xml, ...pfad)
  if (b === undefined) return null
  const t = entities(b.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim()
  return t || null
}

function zahl(xml: string | undefined, ...pfad: string[]): number | null {
  const t = text(xml, ...pfad)
  if (t === null) return null
  const n = Number(t)
  return Number.isFinite(n) ? n : null
}

/** «20251231» (Format 102) → 2025-12-31 */
function datum(xml: string | undefined, ...pfad: string[]): string | null {
  const t = text(xml, ...pfad)
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(t ?? "")
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null
}

export type CiiErgebnis = Partial<BelegDaten>

export function leseCii(xml: string): CiiErgebnis | null {
  if (!istCiiXml(xml)) return null
  const dokument = block(xml, "ExchangedDocument") ?? block(xml, "HeaderExchangedDocument")
  const handel = block(xml, "SupplyChainTradeTransaction") ?? block(xml, "SpecifiedSupplyChainTradeTransaction")
  const vertrag = block(handel, "ApplicableHeaderTradeAgreement") ?? handel
  const abrechnung = block(handel, "ApplicableHeaderTradeSettlement") ?? handel
  const verkaeufer = block(vertrag, "SellerTradeParty")
  const summen = block(abrechnung, "SpecifiedTradeSettlementHeaderMonetarySummation")

  // Steuer-ID des Verkäufers: bevorzugt schemeID="VA" (USt-ID/MWST-Nr.).
  const registrierungen = bloecke(verkaeufer ?? "", "SpecifiedTaxRegistration")
  const mitVa = registrierungen.find((r) => /schemeID="VA"/.test(r.inhalt)) ?? registrierungen[0]
  const mwstNummer = mitVa ? text(mitVa.inhalt, "ID") : null

  // Steuerzeilen der Kopfebene (die Zeilenebene steckt in SpecifiedLineTradeSettlement).
  const kopfOhneZeilen = (abrechnung ?? "").replace(muster("SpecifiedLineTradeSettlement"), "")
  const mwst: MwstZeile[] = bloecke(kopfOhneZeilen, "ApplicableTradeTax")
    .map((b) => ({
      satz: zahl(b.inhalt, "RateApplicablePercent") ?? zahl(b.inhalt, "ApplicablePercent"),
      basis: zahl(b.inhalt, "BasisAmount"),
      betrag: zahl(b.inhalt, "CalculatedAmount"),
    }))
    .filter((z): z is MwstZeile => z.satz !== null && z.betrag !== null)

  const positionen: Position[] = bloecke(handel ?? "", "IncludedSupplyChainTradeLineItem").map(
    ({ inhalt }) => ({
      artikelnummer: text(inhalt, "SpecifiedTradeProduct", "SellerAssignedID"),
      bezeichnung: text(inhalt, "SpecifiedTradeProduct", "Name") ?? "",
      menge: zahl(inhalt, "BilledQuantity"),
      einzelpreis: zahl(inhalt, "NetPriceProductTradePrice", "ChargeAmount"),
      betrag: zahl(inhalt, "LineTotalAmount"),
    })
  )

  const waehrungText = text(abrechnung, "InvoiceCurrencyCode")
  const waehrung = (WAEHRUNGEN as readonly string[]).includes(waehrungText ?? "")
    ? (waehrungText as Waehrung)
    : undefined

  const total = zahl(summen, "GrandTotalAmount") ?? zahl(summen, "DuePayableAmount")
  const ergebnis: CiiErgebnis = {
    lieferant: text(verkaeufer, "Name") ?? undefined,
    beleg_nummer: text(dokument, "ID"),
    datum: datum(dokument, "IssueDateTime"),
    faellig: datum(abrechnung, "SpecifiedTradePaymentTerms", "DueDateDateTime"),
    waehrung,
    total: total === null ? null : runde(total),
    netto: zahl(summen, "TaxBasisTotalAmount"),
    mwst,
    mwst_nummer: mwstNummer,
    iban: text(abrechnung, "PayeePartyCreditorFinancialAccount", "IBANID"),
    referenz: text(abrechnung, "PaymentReference"),
    positionen,
  }
  // Leere Felder weglassen, damit sie andere Quellen nicht überschreiben.
  for (const k of Object.keys(ergebnis) as (keyof CiiErgebnis)[]) {
    const v = ergebnis[k]
    if (v === null || v === undefined || (Array.isArray(v) && v.length === 0)) delete ergebnis[k]
  }
  return ergebnis
}
