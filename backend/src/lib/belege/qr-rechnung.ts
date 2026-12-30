/**
 * Schweizer QR-Rechnung: Inhalt des QR-Codes («SPC»-Datensatz) auslesen.
 *
 * Aufbau nach «Swiss Implementation Guidelines QR-bill» (Version 2.x): ein
 * Feld pro Zeile, feste Reihenfolge. Optional am Ende die strukturierten
 * Rechnungsinformationen nach Swico-Syntax «S1» (Rechnungsnummer, -datum,
 * UID, MWST-Sätze, Zahlungsfrist).
 *
 * Rein; die Bilderkennung des Codes liegt in qr-bild.ts.
 */
import { kompakt } from "./pruefziffern"
import { runde, type MwstZeile, type QrDaten } from "./typen"

export function istQrRechnung(text: string): boolean {
  return /^SPC\r?\n02\d\d\r?\n/.test(text)
}

/** Gibt null zurück, wenn der Text keine (lesbare) QR-Rechnung ist. */
export function leseQrRechnung(text: string): QrDaten | null {
  if (!istQrRechnung(text)) return null
  const z = text.split(/\r?\n/)
  const feld = (i: number) => (z[i] ?? "").trim()
  if (feld(30) !== "EPD") return null

  const iban = kompakt(feld(3))
  const betragText = feld(18)
  const betrag = betragText ? Number(betragText) : null
  const waehrung = feld(19)
  const refTyp = feld(27)
  if (!iban || (waehrung !== "CHF" && waehrung !== "EUR")) return null
  if (refTyp !== "QRR" && refTyp !== "SCOR" && refTyp !== "NON") return null
  if (betrag !== null && !Number.isFinite(betrag)) return null

  const infos = feld(31)
  return {
    iban,
    glaeubiger: feld(5),
    betrag,
    waehrung,
    referenz_typ: refTyp,
    referenz: feld(28) || null,
    mitteilung: feld(29) || null,
    rechnung: infos.startsWith("//S1/") ? leseSwicoS1(infos) : null,
  }
}

/** «//S1/10/1234/11/251231/…» → Tag → Wert. «\/» und «\\» sind maskiert. */
export function swicoFelder(s: string): Map<string, string> {
  const teile: string[] = []
  let aktuell = ""
  const inhalt = s.replace(/^\/\/S1\//, "")
  for (let i = 0; i < inhalt.length; i++) {
    const c = inhalt[i]
    if (c === "\\" && i + 1 < inhalt.length) {
      aktuell += inhalt[++i]
    } else if (c === "/") {
      teile.push(aktuell)
      aktuell = ""
    } else {
      aktuell += c
    }
  }
  teile.push(aktuell)
  const felder = new Map<string, string>()
  for (let i = 0; i + 1 < teile.length; i += 2) felder.set(teile[i], teile[i + 1])
  return felder
}

/** JJMMTT → JJJJ-MM-TT (nur die erste von zwei Daten bei Zeiträumen). */
function swicoDatum(s: string | undefined): string | null {
  const m = /^(\d{2})(\d{2})(\d{2})/.exec(s ?? "")
  if (!m) return null
  const monat = Number(m[2])
  const tag = Number(m[3])
  if (monat < 1 || monat > 12 || tag < 1 || tag > 31) return null
  return `20${m[1]}-${m[2]}-${m[3]}`
}

export function leseSwicoS1(s: string): NonNullable<QrDaten["rechnung"]> {
  const f = swicoFelder(s)
  const mwst: MwstZeile[] = []
  const saetze = f.get("32")
  if (saetze) {
    for (const teil of saetze.split(";")) {
      const [satzText, basisText] = teil.split(":")
      const satz = Number(satzText)
      if (!Number.isFinite(satz)) continue
      if (basisText === undefined) {
        // Ein einziger Satz für den ganzen Betrag; Basis folgt aus dem Total.
        mwst.push({ satz, basis: null, betrag: NaN })
      } else {
        const basis = Number(basisText)
        if (Number.isFinite(basis)) mwst.push({ satz, basis, betrag: runde((basis * satz) / 100) })
      }
    }
  }
  let frist: number | null = null
  for (const teil of (f.get("40") ?? "").split(";")) {
    const [skonto, tage] = teil.split(":").map(Number)
    if (skonto === 0 && Number.isFinite(tage)) frist = tage
  }
  const uid = f.get("30")
  return {
    nummer: f.get("10") || null,
    datum: swicoDatum(f.get("11")),
    mwst_nummer: uid && /^\d{9}$/.test(uid) ? uid : null,
    mwst,
    zahlungsfrist_tage: frist,
  }
}

/**
 * Löst «ein Satz für das ganze Total» in Basis und Steuerbetrag auf, sobald
 * das Total bekannt ist (Total ist inkl. MWST).
 */
export function mwstAusTotal(zeilen: MwstZeile[], total: number | null): MwstZeile[] {
  return zeilen
    .map((z) => {
      if (!Number.isNaN(z.betrag)) return z
      if (total === null || zeilen.length !== 1) return null
      const basis = runde(total / (1 + z.satz / 100))
      return { satz: z.satz, basis, betrag: runde(total - basis) }
    })
    .filter((z): z is MwstZeile => z !== null)
}
