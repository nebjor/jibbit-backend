/**
 * Plausibilitätsprüfungen eines Belegs vor dem Bestätigen.
 *
 * Rein: läuft im Server UND live im Admin-Formular. «fehler» sperrt das
 * Bestätigen, «warnung» muss beim Bestätigen bewusst akzeptiert werden,
 * «info» ist nur ein Hinweis.
 */
import {
  ibanFormatiert,
  ibanGueltig,
  istQrIban,
  kompakt,
  qrReferenzGueltig,
  scorGueltig,
  uidGueltig,
} from "./pruefziffern"
import { runde, type BelegDaten, type Pruefung, type QrDaten } from "./typen"

/** Rundungstoleranz: CHF wird auf 5 Rappen gerundet. */
function toleranz(d: BelegDaten): number {
  return d.waehrung === "CHF" ? 0.05 : 0.02
}

const fmt = (n: number) => n.toFixed(2)

/** MWST-Sätze nach Land und Datum. */
export function mwstSaetze(d: BelegDaten): { land: string; saetze: number[] } {
  const nr = kompakt(d.mwst_nummer ?? "")
  if (nr.startsWith("DE")) return { land: "Deutschland", saetze: [19, 7, 0] }
  if (nr.startsWith("AT")) return { land: "Österreich", saetze: [20, 13, 10, 0] }
  if (d.waehrung === "CHF" || nr.startsWith("CHE")) {
    const neu = !d.datum || d.datum >= "2024-01-01"
    return { land: "die Schweiz", saetze: neu ? [8.1, 2.6, 3.8, 0] : [7.7, 2.5, 3.7, 0] }
  }
  if (d.waehrung === "EUR") return { land: "Deutschland", saetze: [19, 7, 0] }
  return { land: "", saetze: [] }
}

function addTage(datum: string, tage: number): string {
  const d = new Date(`${datum}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + tage)
  return d.toISOString().slice(0, 10)
}

export type PruefKontext = {
  /** Heutiges Datum JJJJ-MM-TT (Zürcher Zeit). */
  heute: string
  qr: QrDaten | null
}

export function pruefeBeleg(d: BelegDaten, k: PruefKontext): Pruefung[] {
  const p: Pruefung[] = []
  const fehler = (feld: Pruefung["feld"], text: string) => p.push({ stufe: "fehler", feld, text })
  const warnung = (feld: Pruefung["feld"], text: string) => p.push({ stufe: "warnung", feld, text })
  const info = (feld: Pruefung["feld"], text: string) => p.push({ stufe: "info", feld, text })
  const tol = toleranz(d)
  const mitBetrag = d.art !== "lieferschein"

  // --- Pflichtfelder
  if (!d.lieferant.trim()) fehler("lieferant", "Absender/Lieferant fehlt.")
  if (!d.datum) fehler("datum", "Belegdatum fehlt.")
  if (mitBetrag && d.total === null) fehler("total", "Gesamtbetrag fehlt.")
  if (mitBetrag && d.total === 0) warnung("total", "Gesamtbetrag ist 0.")
  if (d.total !== null && d.total < 0) info("total", "Negativer Betrag: wird als Gutschrift gebucht.")
  if (!mitBetrag && d.positionen.length === 0)
    warnung("positionen", "Lieferschein ohne Positionen: Ware kann nicht zugeordnet werden.")
  if (mitBetrag && !d.beleg_nummer) warnung("beleg_nummer", "Belegnummer fehlt: Doppelte sind schwerer zu erkennen.")

  // --- Datum
  if (d.datum) {
    if (d.datum > addTage(k.heute, 1)) fehler("datum", `Belegdatum ${d.datum} liegt in der Zukunft.`)
    else if (d.datum < addTage(k.heute, -730)) warnung("datum", `Belegdatum ${d.datum} ist über zwei Jahre alt.`)
  }
  if (d.faellig && d.datum && d.faellig < d.datum)
    fehler("faellig", "Fälligkeit liegt vor dem Belegdatum.")

  // --- MWST-Zeilen
  const { land, saetze } = mwstSaetze(d)
  for (const z of d.mwst) {
    if (saetze.length && !saetze.includes(z.satz))
      warnung("mwst", `MWST-Satz ${z.satz} % ist für ${land} unüblich${d.datum ? ` (Stand ${d.datum})` : ""}.`)
    if (z.basis !== null && Math.abs(runde((z.basis * z.satz) / 100) - z.betrag) > tol)
      fehler(
        "mwst",
        `MWST ${z.satz} % von ${fmt(z.basis)} ergibt ${fmt(runde((z.basis * z.satz) / 100))}, auf dem Beleg steht ${fmt(z.betrag)}.`
      )
  }
  const mwstSumme = runde(d.mwst.reduce((s, z) => s + z.betrag, 0))

  // --- Netto + MWST = Total
  if (d.total !== null && d.mwst.length) {
    const netto = d.netto ?? (d.mwst.every((z) => z.basis !== null) ? runde(d.mwst.reduce((s, z) => s + (z.basis ?? 0), 0)) : null)
    if (netto !== null && Math.abs(runde(netto + mwstSumme) - d.total) > tol)
      fehler("total", `Netto ${fmt(netto)} + MWST ${fmt(mwstSumme)} = ${fmt(runde(netto + mwstSumme))}, Total ist ${fmt(d.total)}.`)
  } else if (d.total !== null && d.netto !== null && Math.abs(d.netto - d.total) > tol) {
    warnung("mwst", "Netto und Total unterscheiden sich, aber keine MWST-Zeile ist erfasst.")
  }

  // --- Positionen
  const mitZeilenbetrag = d.positionen.filter((x) => x.betrag !== null)
  let zeilenFehler = 0
  for (const [i, x] of d.positionen.entries()) {
    if (x.menge !== null && x.einzelpreis !== null && x.betrag !== null) {
      const soll = runde(x.menge * x.einzelpreis)
      if (Math.abs(soll - x.betrag) > Math.max(tol, Math.abs(soll) * 0.005) && ++zeilenFehler <= 3)
        warnung("positionen", `Position ${i + 1}: ${x.menge} × ${fmt(x.einzelpreis)} = ${fmt(soll)}, Zeile sagt ${fmt(x.betrag)} (Rabatt?).`)
    }
  }
  if (mitBetrag && d.total !== null && mitZeilenbetrag.length && mitZeilenbetrag.length === d.positionen.length) {
    const summe = runde(mitZeilenbetrag.reduce((s, x) => s + (x.betrag ?? 0), 0))
    const ziele = [d.total, d.netto, runde(d.total - mwstSumme)].filter((z): z is number => z !== null)
    if (!ziele.some((z) => Math.abs(z - summe) <= Math.max(tol, d.positionen.length * 0.01)))
      warnung(
        "positionen",
        `Summe der Positionen ${fmt(summe)} passt weder zu Netto noch zu Total (Versand, Rabatt oder fehlende Zeile?).`
      )
  }

  // --- MWST-Nummer
  const nr = kompakt(d.mwst_nummer ?? "")
  if (nr.startsWith("CHE") && !uidGueltig(nr))
    fehler("mwst_nummer", "Die Prüfziffer der MWST-Nummer stimmt nicht (Tippfehler?).")
  if (d.waehrung === "CHF" && mwstSumme > 0 && !d.mwst_nummer)
    warnung("mwst_nummer", "MWST ausgewiesen, aber keine MWST-Nummer: ohne sie kein Vorsteuerabzug.")

  // --- Zahlungsangaben
  if (d.iban && !ibanGueltig(d.iban)) fehler("iban", "IBAN ist ungültig (Prüfziffer).")
  const ref = kompakt(d.referenz ?? "")
  if (ref) {
    if (/^\d+$/.test(ref) && !qrReferenzGueltig(ref)) fehler("referenz", "QR-Referenz ist ungültig (Prüfziffer).")
    if (ref.startsWith("RF") && !scorGueltig(ref)) fehler("referenz", "RF-Referenz ist ungültig (Prüfziffer).")
  }
  if (d.iban && istQrIban(d.iban) && !qrReferenzGueltig(ref))
    fehler("referenz", "Eine QR-IBAN braucht eine gültige 27-stellige QR-Referenz.")

  // --- Fremdwährung / Ausland
  if (mitBetrag && d.waehrung !== "CHF") {
    if (d.kurs_chf === null) warnung("kurs_chf", `Umrechnungskurs ${d.waehrung} → CHF fehlt.`)
    else if (d.kurs_chf <= 0 || d.kurs_chf > 5) fehler("kurs_chf", "Umrechnungskurs ist unplausibel.")
  }
  if (d.art === "lieferantenrechnung" && (d.waehrung !== "CHF" || /^(DE|AT)/.test(nr)))
    info(null, "Auslandsrechnung: Zoll und Einfuhrsteuer kommen separat (Zoll- oder Post-Rechnung) und sind dort zu erfassen.")

  // --- Abgleich mit dem QR-Code (der Code gilt vor dem Text)
  if (k.qr) {
    if (k.qr.betrag !== null && d.total !== null && Math.abs(k.qr.betrag - d.total) > 0.005)
      fehler("total", `Der QR-Code nennt ${k.qr.waehrung} ${fmt(k.qr.betrag)}, erfasst ist ${fmt(d.total)}.`)
    if (k.qr.waehrung !== d.waehrung) fehler("waehrung", `Der QR-Code nennt die Währung ${k.qr.waehrung}.`)
    if (d.iban && kompakt(d.iban) !== k.qr.iban)
      warnung("iban", `Der QR-Code nennt die IBAN ${ibanFormatiert(k.qr.iban)}.`)
  }
  return p
}

// ------------------------------------------------------------------ Duplikate

export type Vergleichsbeleg = {
  id: string
  sha256: string
  daten: BelegDaten
}

/** «Hemag Nova AG» und «HEMAG NOVA» gelten als derselbe Absender. */
export function absenderSchluessel(s: string): string {
  return s
    .toLowerCase()
    .replace(/\b(ag|gmbh|sa|sàrl|sarl|kg|co|ltd|inc|ohg|e\.?\s?k\.?)\b/g, "")
    .replace(/[^a-z0-9äöü]/g, "")
}

export function pruefeDuplikate(
  d: BelegDaten,
  eigene: { id: string | null; sha256: string },
  andere: Vergleichsbeleg[]
): Pruefung[] {
  const p: Pruefung[] = []
  const absender = absenderSchluessel(d.lieferant)
  const nummer = kompakt(d.beleg_nummer ?? "")
  const ref = kompakt(d.referenz ?? "")
  for (const b of andere) {
    if (b.id === eigene.id) continue
    if (b.sha256 === eigene.sha256) {
      p.push({ stufe: "fehler", feld: "datei", text: `Dieselbe Datei ist schon als Beleg ${b.id} erfasst.` })
      continue
    }
    const gleicherAbsender = absender !== "" && absenderSchluessel(b.daten.lieferant) === absender
    if (gleicherAbsender && nummer && kompakt(b.daten.beleg_nummer ?? "") === nummer) {
      p.push({ stufe: "fehler", feld: "beleg_nummer", text: `Belegnummer ${d.beleg_nummer} von ${d.lieferant} ist schon erfasst (${b.id}).` })
      continue
    }
    if (ref && kompakt(b.daten.referenz ?? "") === ref) {
      p.push({ stufe: "fehler", feld: "referenz", text: `Dieselbe Zahlungsreferenz ist schon erfasst (${b.id}).` })
      continue
    }
    const gleicheZahlung =
      d.total !== null &&
      b.daten.total === d.total &&
      b.daten.datum === d.datum &&
      (gleicherAbsender || (d.iban && kompakt(b.daten.iban ?? "") === kompakt(d.iban)))
    if (gleicheZahlung)
      p.push({ stufe: "warnung", feld: "total", text: `Gleicher Absender, gleiches Datum und gleicher Betrag wie ${b.id}: doppelt?` })
  }
  return p
}

export function kannBestaetigen(p: Pruefung[]): boolean {
  return !p.some((x) => x.stufe === "fehler")
}

export function warnungsTexte(p: Pruefung[]): string[] {
  return p.filter((x) => x.stufe === "warnung").map((x) => x.text)
}

/** Heutiges Datum in Zürich (JJJJ-MM-TT). */
export function heuteZuerich(jetzt: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Europe/Zurich",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(jetzt)
}
