/**
 * Datentypen der Beleg-Inbox (docs/belege.md).
 *
 * Rein — keine Node-Abhängigkeiten, damit das Admin-Bundle die Typen und die
 * Prüfungen (pruefungen.ts) mitbenutzen kann.
 */

export const BELEG_ARTEN = [
  "lieferantenrechnung",
  "lieferschein",
  "zoll",
  "versand",
  "verpackung",
  "sonstiges",
] as const
export type BelegArt = (typeof BELEG_ARTEN)[number]

export const BELEG_ART_NAMEN: Record<BelegArt, string> = {
  lieferantenrechnung: "Lieferantenrechnung (Ware)",
  lieferschein: "Lieferschein",
  zoll: "Zoll / Einfuhrsteuer",
  versand: "Versand / Porto",
  verpackung: "Verpackungsmaterial",
  sonstiges: "Sonstiges",
}

export const WAEHRUNGEN = ["CHF", "EUR", "USD", "GBP"] as const
export type Waehrung = (typeof WAEHRUNGEN)[number]

export type MwstZeile = {
  /** Satz in Prozent, z.B. 8.1 */
  satz: number
  /** Nettobetrag, auf den der Satz angewendet wird (falls bekannt). */
  basis: number | null
  betrag: number
}

export type Position = {
  artikelnummer: string | null
  bezeichnung: string
  menge: number | null
  einzelpreis: number | null
  /** Zeilentotal (netto oder brutto, je nach Beleg). */
  betrag: number | null
}

/** Die Felder, die du in der Vorschau prüfst und bestätigst. */
export type BelegDaten = {
  art: BelegArt
  lieferant: string
  beleg_nummer: string | null
  /** JJJJ-MM-TT */
  datum: string | null
  faellig: string | null
  waehrung: Waehrung
  /** Bei Fremdwährung: CHF pro 1 Einheit (z.B. 0.94 für EUR). */
  kurs_chf: number | null
  /** Rechnungstotal inkl. MWST. Bei Lieferscheinen ohne Preise leer. */
  total: number | null
  /** Total ohne MWST, falls auf dem Beleg ausgewiesen. */
  netto: number | null
  mwst: MwstZeile[]
  /** z.B. CHE-123.456.789 MWST oder DE123456789 */
  mwst_nummer: string | null
  iban: string | null
  referenz: string | null
  positionen: Position[]
  notiz: string | null
}

/** Woher ein Feld stammt — in der Vorschau als Hinweis angezeigt. */
export type Quelle = "qr" | "zugferd" | "text" | "ki"
export type FeldQuellen = Partial<Record<keyof BelegDaten, Quelle>>

export const QUELLEN_NAMEN: Record<Quelle, string> = {
  qr: "QR-Code",
  zugferd: "E-Rechnung (XML)",
  text: "PDF-Text",
  ki: "KI",
}

/** Was die QR-Rechnung enthielt — unabhängig von späteren Korrekturen. */
export type QrDaten = {
  iban: string
  glaeubiger: string
  betrag: number | null
  waehrung: "CHF" | "EUR"
  referenz_typ: "QRR" | "SCOR" | "NON"
  referenz: string | null
  mitteilung: string | null
  /** Swico-S1-Angaben aus «Rechnungsinformationen», falls vorhanden. */
  rechnung: {
    nummer: string | null
    datum: string | null
    mwst_nummer: string | null
    mwst: MwstZeile[]
    zahlungsfrist_tage: number | null
  } | null
}

export type Pruefstufe = "fehler" | "warnung" | "info"
export type Pruefung = {
  stufe: Pruefstufe
  /** Feld, auf das sich die Meldung bezieht (für die Markierung im Formular). */
  feld: keyof BelegDaten | "datei" | null
  text: string
}

export type BelegStatus = "entwurf" | "bestaetigt"

export type BelegDatei = {
  name: string
  mime: string
  groesse: number
  sha256: string
}

/** Was beim Hochladen automatisch erkannt wurde (Vorschlag, nie verändert). */
export type Erkennung = {
  daten: BelegDaten
  quellen: FeldQuellen
  qr: QrDaten | null
  /** PDF hatte eine Textebene (digital erzeugt, nicht gescannt). */
  textebene: boolean
  hinweise: string[]
}

export type Beleg = {
  version: 1
  id: string
  status: BelegStatus
  datei: BelegDatei
  hochgeladen_am: string
  hochgeladen_von: string | null
  erkennung: Erkennung
  /** Aktueller Stand (Entwurf: bearbeitbar; bestätigt: fest). */
  daten: BelegDaten
  bestaetigt_am: string | null
  bestaetigt_von: string | null
  /** Warnungen, die beim Bestätigen bewusst akzeptiert wurden. */
  akzeptierte_warnungen: string[]
}

export type BelegMeta = Pick<Beleg, "id" | "status" | "hochgeladen_am" | "bestaetigt_am"> & {
  dateiname: string
  art: BelegArt
  lieferant: string
  beleg_nummer: string | null
  datum: string | null
  total: number | null
  waehrung: Waehrung
}

export function leereDaten(): BelegDaten {
  return {
    art: "sonstiges",
    lieferant: "",
    beleg_nummer: null,
    datum: null,
    faellig: null,
    waehrung: "CHF",
    kurs_chf: null,
    total: null,
    netto: null,
    mwst: [],
    mwst_nummer: null,
    iban: null,
    referenz: null,
    positionen: [],
    notiz: null,
  }
}

export function belegMeta(b: Beleg): BelegMeta {
  return {
    id: b.id,
    status: b.status,
    hochgeladen_am: b.hochgeladen_am,
    bestaetigt_am: b.bestaetigt_am,
    dateiname: b.datei.name,
    art: b.daten.art,
    lieferant: b.daten.lieferant,
    beleg_nummer: b.daten.beleg_nummer,
    datum: b.daten.datum,
    total: b.daten.total,
    waehrung: b.daten.waehrung,
  }
}

/** Auf Rappen/Cent runden. */
export function runde(n: number): number {
  return Math.round(n * 100) / 100
}
