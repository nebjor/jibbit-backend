/**
 * Prüfziffern für IBAN, QR-Referenz, Creditor Reference (RF) und die
 * Schweizer UID/MWST-Nummer. Rein (auch im Admin-Bundle benutzt).
 */

/** Leerzeichen raus, Grossbuchstaben. */
export function kompakt(s: string): string {
  return s.replace(/\s+/g, "").toUpperCase()
}

/** ISO 7064 MOD 97-10 über Ziffern und Buchstaben (A=10 … Z=35). */
function mod97(s: string): number {
  let rest = 0
  for (const z of s) {
    const wert = /[0-9]/.test(z) ? z : String(z.charCodeAt(0) - 55)
    for (const ziffer of wert) rest = (rest * 10 + Number(ziffer)) % 97
  }
  return rest
}

export function ibanGueltig(iban: string): boolean {
  const s = kompakt(iban)
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]{10,30}$/.test(s)) return false
  if ((s.startsWith("CH") || s.startsWith("LI")) && s.length !== 21) return false
  return mod97(s.slice(4) + s.slice(0, 4)) === 1
}

/** QR-IBAN: Schweizer IBAN mit Institutskennung 30000–31999 (nur mit QR-Referenz). */
export function istQrIban(iban: string): boolean {
  const s = kompakt(iban)
  if (!/^(CH|LI)\d{19}$/.test(s)) return false
  const iid = Number(s.slice(4, 9))
  return iid >= 30000 && iid <= 31999
}

export function ibanFormatiert(iban: string): string {
  return kompakt(iban).replace(/(.{4})/g, "$1 ").trim()
}

const MOD10_TABELLE = [0, 9, 4, 6, 8, 2, 7, 1, 3, 5]

/** QR-Referenz: 27 Ziffern, letzte ist Prüfziffer (Modulo 10 rekursiv). */
export function qrReferenzGueltig(ref: string): boolean {
  const s = kompakt(ref)
  if (!/^\d{27}$/.test(s)) return false
  let uebertrag = 0
  for (const z of s.slice(0, 26)) uebertrag = MOD10_TABELLE[(uebertrag + Number(z)) % 10]
  return (10 - uebertrag) % 10 === Number(s[26])
}

/** Creditor Reference nach ISO 11649: RF + 2 Prüfziffern + bis 21 Zeichen. */
export function scorGueltig(ref: string): boolean {
  const s = kompakt(ref)
  if (!/^RF\d{2}[A-Z0-9]{1,21}$/.test(s)) return false
  return mod97(s.slice(4) + s.slice(0, 4)) === 1
}

const UID_GEWICHTE = [5, 4, 3, 2, 7, 6, 5, 4]

/** Die 9 Ziffern einer Schweizer UID aus «CHE-123.456.789 MWST» o.ä. */
export function uidZiffern(s: string): string | null {
  const m = /CHE[-\s]?(\d{3})[.\s]?(\d{3})[.\s]?(\d{3})/i.exec(s)
  return m ? m[1] + m[2] + m[3] : null
}

/** UID-Prüfziffer (Modulo 11, Gewichte 5 4 3 2 7 6 5 4; eCH-0097). */
export function uidGueltig(s: string): boolean {
  const z = uidZiffern(s) ?? (/^\d{9}$/.test(s) ? s : null)
  if (!z) return false
  let summe = 0
  for (let i = 0; i < 8; i++) summe += Number(z[i]) * UID_GEWICHTE[i]
  const pz = 11 - (summe % 11)
  if (pz === 10) return false
  return (pz === 11 ? 0 : pz) === Number(z[8])
}

export function uidFormatiert(ziffern: string): string {
  return `CHE-${ziffern.slice(0, 3)}.${ziffern.slice(3, 6)}.${ziffern.slice(6, 9)}`
}

/** Ausländische USt-ID (EU-Format), nur grob: Länderkürzel + 8–12 Zeichen. */
export function euUstIdFormat(s: string): boolean {
  return /^(DE\d{9}|AT U\d{8}|ATU\d{8}|FR[A-Z0-9]{2}\d{9}|IT\d{11}|NL\d{9}B\d{2})$/.test(
    kompakt(s)
  )
}
