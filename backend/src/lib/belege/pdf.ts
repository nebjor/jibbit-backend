/**
 * PDF lesen: Textebene, angehängte Dateien (E-Rechnung) und eingebettete
 * Bilder (gescannte Seiten, QR-Code als Bild).
 *
 * unpdf bündelt PDF.js ohne Abhängigkeiten. Es ist ein reines ES-Modul und
 * wird deshalb dynamisch geladen (der Server läuft als CommonJS).
 */
export type PdfBild = { daten: Uint8Array; breite: number; hoehe: number }

export type PdfInhalt = {
  seiten: string[]
  anhaenge: { name: string; daten: Uint8Array }[]
  bilder: PdfBild[]
}

/** So viele Seiten werden nach Bildern (QR-Code, Scan) durchsucht. */
const MAX_BILD_SEITEN = 4

export async function lesePdf(datei: Buffer): Promise<PdfInhalt> {
  const { getDocumentProxy, extractText, extractAttachments, extractImages } = await import("unpdf")
  const pdf = await getDocumentProxy(new Uint8Array(datei))
  try {
    const { text } = await extractText(pdf, { mergePages: false })
    const anhaenge = (await extractAttachments(pdf).catch(() => [])).map((a) => ({
      name: a.filename,
      daten: a.data,
    }))
    const bilder: PdfBild[] = []
    for (let seite = 1; seite <= Math.min(pdf.numPages, MAX_BILD_SEITEN); seite++) {
      const gefunden = await extractImages(pdf, seite).catch(() => [])
      for (const b of gefunden) {
        if (b.width >= 100 && b.height >= 100) bilder.push({ daten: b.data, breite: b.width, hoehe: b.height })
      }
    }
    return { seiten: text, anhaenge, bilder }
  } finally {
    await pdf.loadingTask.destroy()
  }
}
