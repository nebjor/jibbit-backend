/**
 * Felder aus dem Text eines digitalen PDFs erraten (ohne KI).
 *
 * Absichtlich vorsichtig: Was hier gefunden wird, ist ein Vorschlag mit der
 * Quelle «PDF-Text» und wird in der Vorschau bestätigt. Sicherer sind
 * QR-Code und E-Rechnung; die haben Vorrang (erkennen.ts). Rein.
 */
import { ibanGueltig, kompakt, qrReferenzGueltig, uidFormatiert, uidGueltig, uidZiffern } from "./pruefziffern"
import { runde, type BelegArt, type BelegDaten, type Waehrung } from "./typen"

/** «1'234.50», «1 234.50», «1.234,56», «1234,5» → Zahl. */
export function betragAusText(s: string): number | null {
  let t = s.replace(/[\s'’]/g, "").replace(/[A-Za-z€]/g, "")
  if (/^-?\d{1,3}(\.\d{3})+,\d{1,2}$/.test(t)) t = t.replace(/\./g, "").replace(",", ".")
  else if (/^-?\d{1,3}(,\d{3})+\.\d{1,2}$/.test(t)) t = t.replace(/,/g, "")
  else if (/^-?\d+,\d{1,2}$/.test(t)) t = t.replace(",", ".")
  if (!/^-?\d+(\.\d{1,2})?$/.test(t)) return null
  return runde(Number(t))
}

const BETRAG = String.raw`(\d{1,3}(?:[ '’.]\d{3})*(?:[.,]\d{2})|\d+[.,]\d{2})`

/** «31.12.2025», «31.12.25», «2025-12-31» → 2025-12-31 */
export function datumAusText(s: string): string | null {
  let m = /\b(\d{4})-(\d{2})-(\d{2})\b/.exec(s)
  if (m) return gueltigesDatum(Number(m[1]), Number(m[2]), Number(m[3]))
  m = /\b(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4}|\d{2})\b/.exec(s)
  if (m) {
    const jahr = m[3].length === 2 ? 2000 + Number(m[3]) : Number(m[3])
    return gueltigesDatum(jahr, Number(m[2]), Number(m[1]))
  }
  return null
}

function gueltigesDatum(j: number, m: number, t: number): string | null {
  const d = new Date(Date.UTC(j, m - 1, t))
  if (d.getUTCFullYear() !== j || d.getUTCMonth() !== m - 1 || d.getUTCDate() !== t) return null
  const p = (n: number) => String(n).padStart(2, "0")
  return `${j}-${p(m)}-${p(t)}`
}

type Absender = { muster: RegExp; name: string; art: BelegArt }

/** Bekannte Absender. Reihenfolge zählt: Zoll vor Post (Post verrechnet Zoll). */
export const BEKANNTE_ABSENDER: Absender[] = [
  { muster: /Bundesamt für Zoll|BAZG|Zollverwaltung|Einfuhrsteuer|Zollabgaben/i, name: "BAZG (Zoll)", art: "zoll" },
  { muster: /Hemag\s?Nova/i, name: "Hemag Nova AG", art: "lieferantenrechnung" },
  { muster: /Knistermann/i, name: "Knistermann", art: "lieferantenrechnung" },
  { muster: /Die Schweizerische Post|Post CH AG|PostLogistics/i, name: "Post CH AG", art: "versand" },
  { muster: /\bDHL\b|\bUPS\b|FedEx|\bDPD\b|Planzer/i, name: "", art: "versand" },
  { muster: /Lieferschein|Delivery note|Packing slip/i, name: "", art: "lieferschein" },
  { muster: /Verpackung|Karton|Luftpolster|Klebeband|Ratioform|Raja\b/i, name: "", art: "verpackung" },
]

export type TextErgebnis = Partial<BelegDaten>

export function leseText(text: string): TextErgebnis {
  const t = text.replace(/\u00a0/g, " ")
  const e: TextErgebnis = {}

  for (const a of BEKANNTE_ABSENDER) {
    if (a.muster.test(t)) {
      e.art = a.art
      if (a.name) e.lieferant = a.name
      break
    }
  }

  // Zahlteil einer QR-Rechnung (Text neben dem Code)
  const iban = /\b((?:CH|LI)\d{2}(?: ?[0-9A-Z]{4}){4} ?[0-9A-Z])\b/.exec(t)
  if (iban && ibanGueltig(iban[1])) e.iban = kompakt(iban[1])
  const qrRef = /\b(\d{2}(?: \d{5}){5})\b/.exec(t)
  if (qrRef && qrReferenzGueltig(qrRef[1])) e.referenz = kompakt(qrRef[1])

  const uid = uidZiffern(t)
  if (uid && uidGueltig(uid)) e.mwst_nummer = `${uidFormatiert(uid)} MWST`
  else {
    const ust = /\b(DE ?\d{9}|ATU ?\d{8})\b/.exec(t)
    if (ust) e.mwst_nummer = kompakt(ust[1])
  }

  const chf = (t.match(/\bCHF\b|\bFr\.\s/g) ?? []).length
  const eur = (t.match(/\bEUR\b|€/g) ?? []).length
  if (chf || eur) e.waehrung = (eur > chf ? "EUR" : "CHF") as Waehrung

  const nummer =
    /(?:Rechnungs?-?\s?(?:nummer|nr\.?)|Rechnung\s+Nr\.?|Invoice\s+(?:No\.?|number)|Beleg-?\s?Nr\.?|Lieferschein-?\s?(?:nummer|nr\.?))\s*[:#]?\s*([A-Z0-9][A-Z0-9\-\/.]{2,30})/i.exec(t)
  if (nummer) e.beleg_nummer = nummer[1].replace(/[.]$/, "")

  const datumLabel = /(?:Rechnungsdatum|Belegdatum|Lieferdatum|Datum|Date)\s*:?\s*([0-9.\-\s]{8,12})/i.exec(t)
  const datum = (datumLabel && datumAusText(datumLabel[1])) || datumAusText(t)
  if (datum) e.datum = datum

  const faellig = /(?:Zahlbar bis|fällig am|Fälligkeit|Due date)\s*:?\s*([0-9.\-\s]{8,12})/i.exec(t)
  if (faellig) e.faellig = datumAusText(faellig[1])

  // Total: höchster Betrag hinter einem starken Total-Wort. Der Zahlteil einer
  // QR-Rechnung («Währung Betrag CHF 123.45») zählt mit.
  const totalMuster = new RegExp(
    String.raw`(?:Rechnungsbetrag|Gesamtbetrag|Endbetrag|Zahlbetrag|zu zahlen|Total(?:\s+(?:CHF|EUR|inkl\.?\s*(?:MWST|MwSt|USt)\.?))?|Betrag)\s*:?\s*(?:CHF|EUR|€|Fr\.)?\s*` +
      BETRAG,
    "gi"
  )
  const kandidaten = [...t.matchAll(totalMuster)]
    .map((m) => betragAusText(m[1]))
    .filter((n): n is number => n !== null && n > 0)
  if (kandidaten.length) e.total = Math.max(...kandidaten)

  return e
}
