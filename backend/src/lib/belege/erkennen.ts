/**
 * Beleg automatisch vorausfüllen — lokal, ohne KI.
 *
 * Quellen in absteigender Verlässlichkeit:
 *  1. QR-Code der Schweizer QR-Rechnung (Betrag, IBAN, Referenz, ggf. S1-Infos)
 *  2. E-Rechnung im PDF (ZUGFeRD/Factur-X): alle Felder inkl. Positionen
 *  3. Textebene des PDFs (Heuristik)
 * Eine höhere Quelle überschreibt eine tiefere. Fotos: nur der QR-Code.
 * Später kommt hier die KI als weitere Quelle dazu (für Fotos/Scans und
 * Positionen), mit niedrigerem Rang als QR und E-Rechnung.
 */
import { kompakt, uidFormatiert } from "./pruefziffern"
import { leseQrRechnung, mwstAusTotal } from "./qr-rechnung"
import { leseText } from "./text-heuristik"
import { leereDaten, type BelegDaten, type Erkennung, type FeldQuellen, type QrDaten, type Quelle } from "./typen"
import { leseCii } from "./zugferd"
import { lesePdf, type PdfInhalt } from "./pdf"
import { qrAusBild, qrAusRohbild } from "./qr-bild"

export const PDF_MIME = "application/pdf"
export const BILD_MIMES = ["image/jpeg", "image/png", "image/webp"] as const

export type ErkennungsHelfer = {
  lesePdf: (datei: Buffer) => Promise<PdfInhalt>
  qrAusBild: (datei: Buffer) => Promise<string | null>
  qrAusRohbild: (daten: Uint8Array, breite: number, hoehe: number) => Promise<string | null>
}

const STANDARD_HELFER: ErkennungsHelfer = { lesePdf, qrAusBild, qrAusRohbild }

function uebernehme(daten: BelegDaten, quellen: FeldQuellen, teil: Partial<BelegDaten>, quelle: Quelle) {
  for (const [k, v] of Object.entries(teil) as [keyof BelegDaten, unknown][]) {
    if (v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0)) continue
    ;(daten as Record<string, unknown>)[k] = v
    quellen[k] = quelle
  }
}

function addTage(datum: string, tage: number): string {
  const d = new Date(`${datum}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + tage)
  return d.toISOString().slice(0, 10)
}

/** Felder aus der QR-Rechnung (inkl. Swico S1). */
export function qrFelder(qr: QrDaten): Partial<BelegDaten> {
  const t: Partial<BelegDaten> = {
    iban: qr.iban,
    waehrung: qr.waehrung,
    total: qr.betrag,
    referenz: qr.referenz,
  }
  const r = qr.rechnung
  if (r) {
    t.beleg_nummer = r.nummer
    t.datum = r.datum
    if (r.mwst_nummer) t.mwst_nummer = `${uidFormatiert(r.mwst_nummer)} MWST`
    t.mwst = mwstAusTotal(r.mwst, qr.betrag)
    if (r.datum && r.zahlungsfrist_tage !== null) t.faellig = addTage(r.datum, r.zahlungsfrist_tage)
  }
  return t
}

export async function erkenneBeleg(
  datei: Buffer,
  mime: string,
  helfer?: ErkennungsHelfer
): Promise<Erkennung> {
  const h = helfer ?? STANDARD_HELFER
  const daten = leereDaten()
  const quellen: FeldQuellen = {}
  const hinweise: string[] = []
  let qrText: string | null = null
  let textebene = false

  if (mime === PDF_MIME) {
    const pdf = await h.lesePdf(datei)
    const text = pdf.seiten.join("\n")
    textebene = text.replace(/\s/g, "").length > 50
    if (textebene) uebernehme(daten, quellen, leseText(text), "text")
    else hinweise.push("PDF ohne Textebene (Scan): Lokal wird nur ein QR-Code gelesen, bitte Felder prüfen und ergänzen.")

    for (const a of pdf.anhaenge) {
      if (!/\.xml$/i.test(a.name)) continue
      const cii = leseCii(Buffer.from(a.daten).toString("utf8"))
      if (cii) {
        uebernehme(daten, quellen, cii, "zugferd")
        if (daten.art === "sonstiges") daten.art = "lieferantenrechnung"
        hinweise.push(`E-Rechnung «${a.name}» gefunden: Felder und Positionen daraus übernommen.`)
        break
      }
    }
    for (const b of pdf.bilder) {
      qrText = await h.qrAusRohbild(b.daten, b.breite, b.hoehe)
      if (qrText && leseQrRechnung(qrText)) break
      qrText = null
    }
  } else {
    qrText = await h.qrAusBild(datei)
    hinweise.push("Foto: Lokal wird nur der QR-Code gelesen, die übrigen Felder bitte von Hand ausfüllen.")
  }

  const qr = qrText ? leseQrRechnung(qrText) : null
  if (qr) {
    uebernehme(daten, quellen, qrFelder(qr), "qr")
    if (!daten.lieferant && qr.glaeubiger) {
      daten.lieferant = qr.glaeubiger
      quellen.lieferant = "qr"
    }
    hinweise.push("QR-Rechnung gelesen: Betrag, IBAN und Referenz stammen aus dem QR-Code.")
  } else if (mime === PDF_MIME && daten.iban && quellen.iban === "text") {
    hinweise.push("QR-Code nicht als Bild lesbar; Zahlteil aus dem PDF-Text gelesen.")
  }

  // Mit MWST-Nummer und Positionen ist es eher eine Warenrechnung als «Sonstiges».
  if (daten.art === "sonstiges" && daten.positionen.length && daten.total !== null) daten.art = "lieferantenrechnung"
  if (daten.iban) daten.iban = kompakt(daten.iban)
  return { daten, quellen, qr, textebene, hinweise }
}
