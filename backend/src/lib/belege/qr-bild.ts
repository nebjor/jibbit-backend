/**
 * QR-Code in Fotos und in Bildern aus PDFs finden (lokal, ohne Dienst).
 *
 * sharp dekodiert JPEG/PNG/WebP (und dreht nach EXIF), jsQR liest den Code
 * aus den RGBA-Pixeln. Gesucht wird in mehreren Grössen: Ein ganzes A4-Foto
 * ist für jsQR oft zu gross oder der Code zu klein.
 */
import jsQR from "jsqr"
import sharp from "sharp"

/** Sucht in RGBA-Pixeln (4 Byte pro Pixel). */
export function qrAusRgba(daten: Uint8Array, breite: number, hoehe: number): string | null {
  if (breite < 21 || hoehe < 21 || daten.length < breite * hoehe * 4) return null
  const pixel = new Uint8ClampedArray(daten.buffer, daten.byteOffset, breite * hoehe * 4)
  const code = jsQR(pixel, breite, hoehe, { inversionAttempts: "attemptBoth" })
  return code?.data ?? null
}

/** RGBA-Bild aus einem PDF; grosse Scans werden zusätzlich verkleinert. */
export async function qrAusRohbild(daten: Uint8Array, breite: number, hoehe: number): Promise<string | null> {
  const direkt = qrAusRgba(daten, breite, hoehe)
  if (direkt || Math.max(breite, hoehe) <= 2000) return direkt
  const { data, info } = await sharp(Buffer.from(daten.buffer, daten.byteOffset, breite * hoehe * 4), {
    raw: { width: breite, height: hoehe, channels: 4 },
  })
    .resize({ width: 2000, height: 2000, fit: "inside" })
    .ensureAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true })
  return qrAusRgba(data, info.width, info.height)
}

const BREITEN = [2000, 1200, 3200]

/** Sucht in einer Bilddatei. Liefert den Text des ersten gefundenen Codes. */
export async function qrAusBild(datei: Buffer): Promise<string | null> {
  const meta = await sharp(datei).metadata()
  const original = Math.max(meta.width ?? 0, meta.height ?? 0)
  const versuche = BREITEN.filter((b) => b < original)
  versuche.push(original)
  for (const max of [...new Set(versuche)]) {
    const { data, info } = await sharp(datei)
      .rotate()
      .resize({ width: max, height: max, fit: "inside", withoutEnlargement: true })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })
    const text = qrAusRgba(data, info.width, info.height)
    if (text) return text
  }
  return null
}
